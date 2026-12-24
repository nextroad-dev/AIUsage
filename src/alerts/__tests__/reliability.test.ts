import { dispatchAlerts, dispatchOneOffAlert, type Notifier } from '@/alerts/dispatch';
import type { AlertEvent } from '@/alerts/evaluate';
import { cycleKey, RESET_DRIFT_MS, sameCycleKey } from '@/core/meter-utils';
import type { Meter } from '@/core/types';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { memoryDriver } from '@/test-utils/sqlite';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const RESET = Date.parse('2026-10-10T00:04:59.900Z');
const meter = (at: number): Meter => ({
  id: 'weekly',
  label: 'Weekly',
  kind: { type: 'percent', used: 99 },
  scope: { type: 'overall' },
  resetsAt: new Date(at).toISOString(),
});
const event = (over: Partial<AlertEvent> = {}): AlertEvent => ({
  ruleId: 'codex|global-reset',
  cycleKey: 'codex:global-reset:2026-10-06T11:00:00Z',
  kind: 'global-reset',
  accountId: 'a',
  title: 'Codex global reset occurred',
  body: 'Quota reset',
  ...over,
});
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const notifier: Notifier = {
    permission: jest.fn(async () => 'granted' as const),
    send: jest.fn(async () => {}),
    scheduled: jest.fn(async () => []),
    cancel: jest.fn(async () => {}),
  };
  return {
    db,
    repos,
    notifier,
    deps: { alerts: repos.alerts, notifier, now: () => NOW },
  };
}

describe('reset identity drift', () => {
  it('matches timestamp drift in either direction across rounding boundaries, with old key formats', () => {
    const key = cycleKey('a', meter(RESET));
    expect(sameCycleKey(key, cycleKey('a', meter(RESET + 200)))).toBe(true);
    expect(sameCycleKey(key, cycleKey('a', meter(RESET - RESET_DRIFT_MS)))).toBe(true);
    expect(sameCycleKey(key, cycleKey('a', meter(RESET + RESET_DRIFT_MS)))).toBe(true);
    expect(sameCycleKey(key, cycleKey('a', meter(RESET + RESET_DRIFT_MS + 1)))).toBe(false);
    expect(
      sameCycleKey('a:weekly:2026-10-10T00:00:00Z', 'a:weekly:2026-10-10T08:00:01+08:00'),
    ).toBe(true);
    expect(sameCycleKey(key, cycleKey('a', meter(RESET + 7 * 86_400_000)))).toBe(false);
  });

  it('keeps accounts, meter/model scopes, thresholds and invalid/non-reset keys distinct', () => {
    const base = 'a:weekly:2026-10-10T00:00:00Z';
    expect(sameCycleKey(base, base)).toBe(true);
    expect(sameCycleKey('a:weekly:none', base)).toBe(false);
    expect(sameCycleKey(base, 'a:weekly:none')).toBe(false);
    expect(sameCycleKey(base, base.replace('a:', 'b:'))).toBe(false);
    expect(sameCycleKey(base, base.replace('weekly:', 'weekly:opus:'))).toBe(false);
    expect(sameCycleKey(`${base}:0.8`, `${base}:0.9`)).toBe(false);
    expect(sameCycleKey(`${base}:0.8`, `${base.replace('00:00:00', '00:00:01')}:0.8`)).toBe(true);
    expect(sameCycleKey('a:weekly:2026-99-10T00:00:00Z', base)).toBe(false);
    expect(sameCycleKey(base, 'a:weekly:2026-99-10T00:00:00Z')).toBe(false);
  });

  it('deduplicates against the persisted firing across restarts, without drift accumulating forever', async () => {
    const s = await setup();
    const rule = 'a|weekly|usage-over|0.95';
    const first = event({
      ruleId: rule,
      cycleKey: cycleKey('a', meter(RESET)),
      kind: 'usage-over',
    });
    expect(await dispatchAlerts([first], s.deps)).toEqual({
      sent: 1,
      skipped: 0,
    });
    const restarted = createRepos(s.db);
    for (const delta of [-RESET_DRIFT_MS, 200, RESET_DRIFT_MS]) {
      expect(
        await dispatchAlerts([{ ...first, cycleKey: cycleKey('a', meter(RESET + delta)) }], {
          ...s.deps,
          alerts: restarted.alerts,
        }),
      ).toEqual({ sent: 0, skipped: 1 });
    }
    expect(
      await dispatchAlerts(
        [
          {
            ...first,
            cycleKey: cycleKey('a', meter(RESET + RESET_DRIFT_MS + 1)),
          },
        ],
        s.deps,
      ),
    ).toEqual({ sent: 1, skipped: 0 });
    expect(
      await dispatchAlerts(
        [{ ...first, cycleKey: cycleKey('a', meter(RESET + 7 * 86_400_000)) }],
        s.deps,
      ),
    ).toEqual({ sent: 1, skipped: 0 });
    expect(s.notifier.send).toHaveBeenCalledTimes(3);
  });

  it('clears all tolerant matches to rearm a rule without clearing other rules or cycles', async () => {
    const { repos } = await setup();
    const first = cycleKey('a', meter(RESET));
    const moved = cycleKey('a', meter(RESET + 200));
    const next = cycleKey('a', meter(RESET + 7 * 86_400_000));
    for (const key of [first, moved, next]) await repos.alerts.markFired('rule', key, NOW);
    await repos.alerts.markFired('other', first, NOW);
    await repos.alerts.clearFired('rule', cycleKey('a', meter(RESET - 200)));
    expect(await repos.alerts.hasFired('rule', first)).toBe(false);
    expect(await repos.alerts.hasFired('rule', next)).toBe(true);
    expect(await repos.alerts.hasFired('other', first)).toBe(true);
    await repos.alerts.clearFired('missing', first);
  });
});

describe('concurrent Codex reset delivery', () => {
  it('serializes concurrent check/send/mark across one-off and cycle dispatchers', async () => {
    const s = await setup();
    const sending = gate();
    const entered = gate();
    jest.mocked(s.notifier.send).mockImplementationOnce(async () => {
      entered.release();
      await sending.promise;
    });
    const reads = jest.spyOn(s.repos.alerts, 'hasFired');
    const first = dispatchOneOffAlert(event(), s.deps);
    await entered.promise;
    const second = dispatchOneOffAlert(event(), s.deps);
    const third = dispatchAlerts([event()], {
      ...s.deps,
      manageSchedules: false,
    });
    await Promise.resolve();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(s.notifier.send).toHaveBeenCalledTimes(1);
    sending.release();
    expect(await Promise.all([first, second, third])).toEqual([
      { sent: 1, skipped: 0 },
      { sent: 0, skipped: 1 },
      { sent: 0, skipped: 1 },
    ]);
    expect(s.notifier.send).toHaveBeenCalledTimes(1);
    expect(s.notifier.scheduled).not.toHaveBeenCalled();
  });

  it('waits for persistence before checking the next duplicate, even across notifier adapters', async () => {
    const s = await setup();
    const saving = gate();
    const entered = gate();
    const mark = s.repos.alerts.markFired.bind(s.repos.alerts);
    jest.spyOn(s.repos.alerts, 'markFired').mockImplementationOnce(async (...args) => {
      entered.release();
      await saving.promise;
      return mark(...args);
    });
    const first = dispatchOneOffAlert(event(), s.deps);
    await entered.promise;
    const otherNotifier = { ...s.notifier, send: jest.fn(async () => {}) };
    const second = dispatchOneOffAlert(event(), {
      ...s.deps,
      notifier: otherNotifier,
    });
    await Promise.resolve();
    expect(otherNotifier.send).not.toHaveBeenCalled();
    saving.release();
    expect(await first).toEqual({ sent: 1, skipped: 0 });
    expect(await second).toEqual({ sent: 0, skipped: 1 });
    expect(otherNotifier.send).not.toHaveBeenCalled();
  });

  it('releases the queue after permission/read errors and retries native rejection once', async () => {
    const s = await setup();
    const readFailure = new Error('DB temporarily unavailable');
    jest.spyOn(s.repos.alerts, 'hasFired').mockRejectedValueOnce(readFailure);
    const first = dispatchOneOffAlert(event(), s.deps);
    const second = dispatchOneOffAlert(event(), s.deps);
    await expect(first).rejects.toBe(readFailure);
    expect(await second).toEqual({ sent: 1, skipped: 0 });

    const next = event({ cycleKey: 'next-reset' });
    const permissionFailure = new Error('native permission query failed');
    jest.mocked(s.notifier.permission).mockRejectedValueOnce(permissionFailure);
    const failed = dispatchOneOffAlert(next, s.deps);
    jest.mocked(s.notifier.send).mockRejectedValueOnce(new Error('OS temporarily refused'));
    const retry = dispatchOneOffAlert(next, s.deps);
    const again = dispatchOneOffAlert(next, s.deps);
    await expect(failed).rejects.toBe(permissionFailure);
    expect(await retry).toEqual({ sent: 0, skipped: 0 });
    expect(await again).toEqual({ sent: 1, skipped: 0 });
    expect(await dispatchOneOffAlert(next, s.deps)).toEqual({
      sent: 0,
      skipped: 1,
    });
    expect(s.notifier.send).toHaveBeenCalledTimes(3);
  });

  it('does not serialize unrelated alert repositories', async () => {
    const a = await setup();
    const b = await setup();
    const wait = gate();
    jest.mocked(a.notifier.send).mockImplementationOnce(() => wait.promise);
    const first = dispatchOneOffAlert(event(), a.deps);
    expect(await dispatchOneOffAlert(event(), b.deps)).toEqual({
      sent: 1,
      skipped: 0,
    });
    wait.release();
    expect(await first).toEqual({ sent: 1, skipped: 0 });
  });
});
