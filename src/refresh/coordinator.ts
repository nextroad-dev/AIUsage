import { dispatchAlerts, type Notifier } from '@/alerts/dispatch';
import { detectEarlyResets, EARLY_RESET_KEY, type WeeklySeen } from '@/alerts/early-reset';
import { evaluateAlerts, mergeAlertSettings, rearmableAlerts } from '@/alerts/evaluate';
import { loadViews } from '@/data/load';
import { withAlertScheduleLock } from '@/data/alert-schedules';
import type { AccountView } from '@/data/summary';
import {
  refreshAccount,
  refreshAll,
  type RefreshDeps,
  type RefreshOutcome,
} from '@/refresh/refresh-account';

export interface CycleDeps extends RefreshDeps {
  notifier: Notifier;
  /** receives the fresh views after each cycle, e.g. to update the home screen widget */
  publish?: (views: AccountView[], now: Date) => Promise<void>;
  /** Optional auxiliary public data. Runs independently; never delays personal usage/alerts. */
  refreshPublicData?: () => Promise<void>;
}

export interface CycleResult {
  outcomes: Record<string, RefreshOutcome>;
  alertsSent: number;
  pruned: boolean;
  /** the time budget ran out before every step finished */
  timedOut: boolean;
}

/** The caller stopped waiting, but the original cycle has now really finished. */
export type LateRefreshCompletion = { type: 'completed'; result: CycleResult } | { type: 'failed' };

const completionListeners = new Set<(event: LateRefreshCompletion) => void>();

export function subscribeLateRefreshCompletion(
  listener: (event: LateRefreshCompletion) => void,
): () => void {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

function publishLateCompletion(event: LateRefreshCompletion): void {
  for (const listener of completionListeners) {
    try {
      listener(event);
    } catch {
      // A UI subscriber must not turn completed refresh work into a failed cycle.
    }
  }
}

const DAY = 86_400_000;
const PRUNE_EVERY_MS = DAY;
const ALERT_STATE_KEEP_MS = 180 * DAY;

let running: Promise<CycleResult> | undefined;

/** Test hook: forget an in-flight cycle. */
export function resetCoordinatorForTests(): void {
  running = undefined;
  completionListeners.clear();
}

async function maintenance(deps: CycleDeps): Promise<boolean> {
  const { repos, now } = deps;
  const nowMs = now().getTime();
  const last = Number((await repos.settings.get('lastPruneAt')) ?? 0);
  if (nowMs - last < PRUNE_EVERY_MS) return false;
  await repos.snapshots.prune(nowMs);
  await repos.alerts.pruneState(nowMs - ALERT_STATE_KEEP_MS);
  await repos.settings.set('lastPruneAt', String(nowMs));
  return true;
}

async function evaluateAndPublish(deps: CycleDeps): Promise<number> {
  const { repos, now } = deps;
  const { views, sent } = await withAlertScheduleLock(deps.notifier, async () => {
    const views = await loadViews(repos, now());
    const settings = mergeAlertSettings(await repos.settings.getJson('alerts', null));
    const overrides = await repos.alerts.rules();
    const autoViews = views.filter((v) => v.source === 'auto');
    const events = evaluateAlerts({ views: autoViews, settings, overrides, now: now() });
    // Keep early-reset observations even with the setting off, but serialize alert-state writes
    // and scheduling with local settings changes and concurrent single-account refreshes.
    const seen = await repos.settings.getJson<WeeklySeen>(EARLY_RESET_KEY, {}).catch(() => ({}));
    const early = detectEarlyResets(
      views,
      seen ?? {},
      now(),
      settings.enabled && settings.earlyReset,
    );
    events.push(...early.events);
    await repos.settings.setJson(EARLY_RESET_KEY, early.next).catch(() => {});
    const rearm = rearmableAlerts({ views: autoViews, settings, overrides });
    const { sent } = await dispatchAlerts(events, {
      alerts: repos.alerts,
      notifier: deps.notifier,
      now: () => now().getTime(),
      rearm,
    });
    return { views, sent };
  });
  await deps.publish?.(views, now()).catch(() => {});
  return sent;
}

async function doCycle(
  deps: CycleDeps,
  opts: { force?: boolean; accountIds?: string[] },
): Promise<Omit<CycleResult, 'timedOut'>> {
  const outcomes = await refreshAll(deps, opts);
  void Promise.resolve()
    .then(() => deps.refreshPublicData?.())
    .catch(() => {});
  const alertsSent = await evaluateAndPublish(deps);
  const pruned = await maintenance(deps);
  return { outcomes, alertsSent, pruned };
}

/** Refresh one account, then run the same alert/reset evaluation and widget sync as a full cycle. */
export async function runAccountRefreshCycle(
  deps: CycleDeps,
  accountId: string,
  opts: { force?: boolean } = {},
): Promise<RefreshOutcome> {
  const outcome = await refreshAccount(deps, accountId, opts);
  await evaluateAndPublish(deps);
  return outcome;
}

/**
 * One full cycle: refresh every account, evaluate alert rules against the fresh data, send due
 * notifications, then housekeeping (daily retention prune). Used by the foreground (app open,
 * pull to refresh) and the background task. Only one cycle runs at a time; callers arriving
 * while one is in flight share its result. `budgetMs` bounds how long the caller waits (iOS gives
 * background tasks well under a minute). Unexpected failures reject; they are never reported
 * as a successful cycle with no outcomes.
 */
export function runRefreshCycle(
  deps: CycleDeps,
  opts: { force?: boolean; budgetMs?: number; accountIds?: string[] } = {},
): Promise<CycleResult> {
  if (running) return running;
  const budget = opts.budgetMs ?? 25_000;
  const work = doCycle(deps, opts).then((r) => ({ ...r, timedOut: false }));
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CycleResult>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve({ outcomes: {}, alertsSent: 0, pruned: false, timedOut: true });
    }, budget);
  });
  const p: Promise<CycleResult> = Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
  running = p;
  // The slot is released when the real work ends, not when the budget expires, so a slow cycle
  // is never overlapped by a second one.
  work.then(
    (result) => {
      if (running === p) running = undefined;
      if (timedOut) publishLateCompletion({ type: 'completed', result });
    },
    () => {
      if (running === p) running = undefined;
      if (timedOut) publishLateCompletion({ type: 'failed' });
    },
  );
  return p;
}
