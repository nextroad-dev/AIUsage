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

const isTimed = (id: string) => id.endsWith('|window-reset');

/**
 * A scheduled "window has reset" notice stays only while an event still asks for it. One whose
 * window is no longer used up, whose account is gone, or whose setting was turned off is
 * withdrawn, so a quiet subscription never gets a reset notice. Never throws.
 */
async function withdrawStale(events: AlertEvent[], notifier: Notifier): Promise<void> {
  try {
    const wanted = new Set(events.filter((e) => e.at !== undefined).map((e) => e.ruleId));
    for (const id of await notifier.scheduled()) {
      if (isTimed(id) && !wanted.has(id)) await notifier.cancel(id).catch(() => undefined);
    }
  } catch {
    // tried again on the next cycle
  }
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
    /** alert states to clear before checking whether events already fired */
    rearm?: { ruleId: string; cycleKey: string }[];
  },
): Promise<{ sent: number; skipped: number }> {
  let sent = 0;
  let skipped = 0;
  for (const r of deps.rearm ?? []) {
    await deps.alerts.clearFired(r.ruleId, r.cycleKey);
  }
  await withdrawStale(events, deps.notifier);
  if (events.length === 0) return { sent, skipped };
  const permission = await deps.notifier.permission();

  for (const e of events) {
    if (e.at !== undefined) {
      // scheduled for later: (re)schedule every cycle so a moved reset time stays accurate
      if (permission !== 'granted' || e.at <= deps.now()) continue;
      try {
        await deps.notifier.send(e);
        sent++;
      } catch {
        // retried on the next cycle
      }
      continue;
    }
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
}

/**
 * Sends one immediate alert without withdrawing scheduled window-reset notices. Used by monitors
 * that run outside the account/meter alert cycle, such as the Codex global reset.
 */
export async function dispatchOneOffAlert(
  event: AlertEvent,
  deps: { alerts: AlertRepo; notifier: Notifier; now: () => number },
): Promise<{ sent: number; skipped: number }> {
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
}
