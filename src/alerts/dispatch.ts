import type { AlertEvent } from '@/alerts/evaluate';
import type { AlertRepo } from '@/db/repos';

export type PermissionState = 'granted' | 'denied' | 'undetermined';

export interface Notifier {
  permission(): Promise<PermissionState>;
  /**
   * Resolves when the notification was handed to the OS; rejects if it could not be. Events with
   * `at` are scheduled for that time, replacing a pending one with the same `ruleId`.
   */
  send(event: AlertEvent): Promise<void>;
  /** identifiers of notifications scheduled for later and not delivered yet */
  scheduled(): Promise<string[]>;
  /** withdraws a scheduled notification; unknown identifiers are ignored */
  cancel(id: string): Promise<void>;
}

// Existing identifiers are `${accountId}|${meterKey}|window-reset`; do not claim arbitrary IDs
// merely because they happen to have a similar suffix.
const isTimed = (id: string) => /^[^|]+\|.+\|window-reset$/.test(id);

interface ScheduledDeps {
  notifier: Notifier;
  now: () => number;
}

interface ScheduledResult {
  sent: number;
  permission?: PermissionState;
}

// Foreground refreshes and settings changes share the same native notification store. Serialize
// their read/cancel/send operations so a late send cannot outlive a newer, awaited withdrawal.
const scheduledQueues = new WeakMap<Notifier, Promise<void>>();

/**
 * Keep only the desired, permitted future reset reminders. Other notification identifiers belong
 * to other features and must not be touched. Native failures are retried on the next sync.
 */
async function withdrawStale(wanted: Set<string>, notifier: Notifier): Promise<void> {
  try {
    for (const id of await notifier.scheduled()) {
      if (isTimed(id) && !wanted.has(id)) await notifier.cancel(id).catch(() => undefined);
    }
  } catch {
    // tried again on the next cycle
  }
}

async function reconcileScheduledAlerts(
  events: AlertEvent[],
  deps: ScheduledDeps,
): Promise<ScheduledResult> {
  let permission: PermissionState | undefined;
  let permissionFailure: { error: unknown } | undefined;
  if (events.length > 0) {
    try {
      permission = await deps.notifier.permission();
    } catch (error) {
      // Fail closed, but preserve the error after attempting to remove existing reminders.
      permissionFailure = { error };
    }
  }

  const wanted = new Map<string, AlertEvent>();
  if (permission === 'granted') {
    for (const e of events) {
      if (
        e.kind === 'window-reset' &&
        isTimed(e.ruleId) &&
        e.at !== undefined &&
        Number.isFinite(e.at) &&
        e.at > deps.now()
      ) {
        wanted.set(e.ruleId, e);
      }
    }
  }
  await withdrawStale(new Set(wanted.keys()), deps.notifier);
  if (permissionFailure) throw permissionFailure.error;

  let sent = 0;
  for (const e of wanted.values()) {
    // Reading/cancelling native notifications may take time. A now-expired trigger must not
    // become an immediate notification or leave an older pending copy with the same identifier.
    if (e.at! <= deps.now()) {
      await deps.notifier.cancel(e.ruleId).catch(() => undefined);
      continue;
    }
    try {
      await deps.notifier.send(e);
      sent++;
    } catch {
      // retried on the next sync
    }
  }
  return { sent, permission };
}

function queueScheduledAlerts(events: AlertEvent[], deps: ScheduledDeps): Promise<ScheduledResult> {
  const previous = scheduledQueues.get(deps.notifier) ?? Promise.resolve();
  const snapshot = events.map((event) => ({ ...event }));
  const work = previous.then(() => reconcileScheduledAlerts(snapshot, deps));
  // A rejected native permission read must not poison later syncs.
  const tail = work.then(
    () => undefined,
    () => undefined,
  );
  scheduledQueues.set(deps.notifier, tail);
  void tail.then(() => {
    if (scheduledQueues.get(deps.notifier) === tail) scheduledQueues.delete(deps.notifier);
  });
  return work;
}

/**
 * Reconcile the complete app-wide desired schedule, without network access, alert-state writes or
 * immediate notifications. Only finite future window-reset events with existing timed IDs are
 * scheduled; denied/undetermined permission withdraws all managed reminders. An empty list also
 * withdraws them, without asking for permission. Counts OS-accepted schedules, not deliveries.
 *
 * Calls using the same Notifier instance are serialized in invocation order. Callers must derive
 * events from current settings/accounts and must not submit an older snapshot after a newer one;
 * this layer cannot detect stale inputs or serialize separate JS runtimes. Cancellation/send
 * failures are best effort; a permission-read failure rejects after withdrawal is attempted.
 */
export async function syncScheduledAlerts(
  events: AlertEvent[],
  deps: ScheduledDeps,
): Promise<{ sent: number }> {
  const { sent } = await queueScheduledAlerts(events, deps);
  return { sent };
}

// Check/send/mark is one critical section for every immediate dispatcher sharing persisted
// alert state. Concurrent foreground/background Codex reset checks must not both pass hasFired.
const immediateQueues = new WeakMap<AlertRepo, Promise<unknown>>();

function queueImmediateAlerts<T>(alerts: AlertRepo, work: () => Promise<T>): Promise<T> {
  const previous = immediateQueues.get(alerts) ?? Promise.resolve();
  const next = previous.then(work);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  immediateQueues.set(alerts, tail);
  void tail.then(() => {
    if (immediateQueues.get(alerts) === tail) immediateQueues.delete(alerts);
  });
  return next;
}

/**
 * Sends events that have not fired yet in their reset cycle. An event is recorded as fired only
 * after the OS accepted it, so a denied permission or a transient failure does not silently
 * swallow the alert. Lower thresholds crossed in the same cycle are recorded without sending.
 */
export async function dispatchAlerts(
  events: AlertEvent[],
  deps: {
    alerts: AlertRepo;
    notifier: Notifier;
    now: () => number;
    /** false when the caller reconciles timed reminders separately from fresh local state */
    manageSchedules?: boolean;
    /** alert states to clear before checking whether events already fired */
    rearm?: { ruleId: string; cycleKey: string }[];
  },
): Promise<{ sent: number; skipped: number }> {
  return queueImmediateAlerts(deps.alerts, async () => {
    let skipped = 0;
    for (const r of deps.rearm ?? []) {
      await deps.alerts.clearFired(r.ruleId, r.cycleKey);
    }
    let sent = 0;
    let permission: PermissionState | undefined;
    if (deps.manageSchedules !== false) {
      const scheduled = await queueScheduledAlerts(events, deps);
      sent = scheduled.sent;
      permission = scheduled.permission;
    } else if (events.some((e) => e.at === undefined)) {
      permission = await deps.notifier.permission();
    }

    for (const e of events) {
      if (e.at !== undefined) continue;
      if (await deps.alerts.hasFired(e.ruleId, e.cycleKey)) {
        skipped++;
        continue;
      }
      if (permission !== 'granted') continue;
      try {
        await deps.notifier.send(e);
      } catch {
        continue; // try again on the next cycle
      }
      await deps.alerts.markFired(e.ruleId, e.cycleKey, deps.now());
      for (const lower of e.alsoMarkFired ?? []) {
        await deps.alerts.markFired(lower.ruleId, lower.cycleKey, deps.now());
      }
      sent++;
    }
    return { sent, skipped };
  });
}

/**
 * Sends one immediate alert without withdrawing scheduled window-reset notices. Used by monitors
 * that run outside the account/meter alert cycle, such as the Codex global reset.
 */
export async function dispatchOneOffAlert(
  event: AlertEvent,
  deps: { alerts: AlertRepo; notifier: Notifier; now: () => number },
): Promise<{ sent: number; skipped: number }> {
  return queueImmediateAlerts(deps.alerts, async () => {
    if (await deps.alerts.hasFired(event.ruleId, event.cycleKey)) return { sent: 0, skipped: 1 };
    if ((await deps.notifier.permission()) !== 'granted') return { sent: 0, skipped: 0 };
    try {
      await deps.notifier.send(event);
    } catch {
      return { sent: 0, skipped: 0 }; // retried on the next cycle
    }
    await deps.alerts.markFired(event.ruleId, event.cycleKey, deps.now());
    for (const lower of event.alsoMarkFired ?? []) {
      await deps.alerts.markFired(lower.ruleId, lower.cycleKey, deps.now());
    }
    return { sent: 1, skipped: 0 };
  });
}
