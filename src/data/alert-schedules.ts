import { syncScheduledAlerts, type Notifier } from '@/alerts/dispatch';
import { evaluateAlerts, mergeAlertSettings } from '@/alerts/evaluate';
import { loadViews } from '@/data/load';
import type { Repos } from '@/db/repos';

interface ScheduleDeps {
  repos: Repos;
  notifier: Notifier;
  now: () => Date;
}

const queues = new WeakMap<Notifier, Promise<unknown>>();

/** Share the queue with refresh evaluation so an older cycle cannot re-arm a disabled alert. */
export function withAlertScheduleLock<T>(notifier: Notifier, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(notifier) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(notifier, tail);
  void tail.then(() => {
    if (queues.get(notifier) === tail) queues.delete(notifier);
  });
  return next;
}

/**
 * Reconcile only future notifications from current local state. Saving settings, pausing or
 * removing an account must not need a provider refresh, or send immediate threshold alerts.
 * Read inside the shared queue, not before it: queued mutations may have changed the rules.
 */
export function reconcileAlertSchedules(deps: ScheduleDeps): Promise<{ sent: number }> {
  return withAlertScheduleLock(deps.notifier, async () => {
    const settings = mergeAlertSettings(await deps.repos.settings.getJson('alerts', null));
    const events =
      settings.enabled && settings.windowReset
        ? evaluateAlerts({
            views: (await loadViews(deps.repos, deps.now())).filter((v) => v.source === 'auto'),
            settings,
            overrides: await deps.repos.alerts.rules(),
            now: deps.now(),
          })
        : [];
    return syncScheduledAlerts(events, {
      notifier: deps.notifier,
      now: () => deps.now().getTime(),
    });
  });
}
