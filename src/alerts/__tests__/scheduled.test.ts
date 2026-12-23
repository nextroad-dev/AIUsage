import {
  dispatchAlerts,
  syncScheduledAlerts,
  type Notifier,
  type PermissionState,
} from '@/alerts/dispatch';
import { evaluateAlerts, mergeAlertSettings, type AlertEvent } from '@/alerts/evaluate';
import type { AccountView } from '@/data/summary';
import type { AlertRepo, AlertRule } from '@/db/repos';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const MINUTE = 60_000;

const event = (over: Partial<AlertEvent> = {}): AlertEvent => ({
  ruleId: 'a|session|window-reset',
  cycleKey: 'a:session:cycle',
  kind: 'window-reset',
  accountId: 'a',
  title: 'Expected reset',
  body: 'Refresh to confirm your quota.',
  at: NOW + MINUTE,
  ...over,
});

function setup() {
  const state = { permission: 'granted' as PermissionState, now: NOW };
  const pending = new Map<string, AlertEvent>();
  const notifier = {
    permission: jest.fn(async () => state.permission),
    send: jest.fn(async (e: AlertEvent) => {
      if (e.at !== undefined) pending.set(e.ruleId, e);
    }),
    scheduled: jest.fn(async () => [...pending.keys()]),
    cancel: jest.fn(async (id: string) => {
      pending.delete(id);
    }),
  } satisfies Notifier;
  return { state, pending, notifier, deps: { notifier, now: () => state.now } };
}

const view = (): AccountView => ({
  account: {
    id: 'a',
    providerId: 'codex',
    label: 'Work',
    authMethod: 'oauthPkce',
    sortOrder: 0,
    createdAt: 1,
  },
  source: 'auto',
  health: null,
  snapshot: {
    providerId: 'codex',
    accountId: 'a',
    fetchedAt: new Date(NOW).toISOString(),
    status: { type: 'ok' },
    meters: [
      {
        id: 'session',
        label: '5-hour window',
        kind: { type: 'percent', used: 100 },
        scope: { type: 'overall' },
        resetsAt: new Date(NOW + MINUTE).toISOString(),
      },
    ],
  },
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('syncScheduledAlerts', () => {
  it.each(['all-off', 'reset-off', 'removed', 'paused', 'meter-off'] as const)(
    'immediately withdraws an existing reminder after %s, without a refresh or immediate alert',
    async (change) => {
      const s = setup();
      const input = {
        views: [view()],
        settings: mergeAlertSettings(null),
        overrides: [] as AlertRule[],
        now: new Date(NOW),
      };
      const initial = evaluateAlerts(input);
      expect(initial.some((e) => e.at === undefined)).toBe(true);
      expect(await syncScheduledAlerts(initial, s.deps)).toEqual({ sent: 1 });
      expect([...s.pending.keys()]).toEqual(['a|session|window-reset']);
      expect(s.notifier.send.mock.calls.every(([e]) => e.at !== undefined)).toBe(true);

      if (change === 'all-off') input.settings.enabled = false;
      if (change === 'reset-off') input.settings.windowReset = false;
      if (change === 'removed') input.views = [];
      if (change === 'paused') input.views[0].paused = true;
      if (change === 'meter-off') {
        input.overrides = [
          {
            id: 'a|session|override',
            accountId: 'a',
            meterId: 'session',
            kind: 'usage-over',
            threshold: 1,
            enabled: false,
          },
        ];
      }
      const updated = evaluateAlerts(input);
      expect(updated.filter((e) => e.at !== undefined)).toEqual([]);
      expect(await syncScheduledAlerts(updated, s.deps)).toEqual({ sent: 0 });
      expect(s.pending.size).toBe(0);
      expect(s.notifier.cancel).toHaveBeenCalledWith('a|session|window-reset');
      expect(s.notifier.send).toHaveBeenCalledTimes(1);
    },
  );

  it('replaces a moved reset time under the same stable identifier, without stacking copies', async () => {
    const s = setup();
    const initial = event();
    const moved = event({ at: NOW + 2 * MINUTE, cycleKey: 'a:session:moved' });
    expect(await syncScheduledAlerts([initial], s.deps)).toEqual({ sent: 1 });
    expect(await syncScheduledAlerts([moved], s.deps)).toEqual({ sent: 1 });
    expect([...s.pending.values()]).toEqual([moved]);
    expect(s.notifier.cancel).not.toHaveBeenCalled();
  });

  it.each([NOW, NOW - 1, NaN, Infinity, -Infinity])(
    'withdraws rather than schedules a past or invalid trigger (%s)',
    async (at) => {
      const s = setup();
      await syncScheduledAlerts([event()], s.deps);
      expect(await syncScheduledAlerts([event({ at })], s.deps)).toEqual({ sent: 0 });
      expect(s.pending.size).toBe(0);
      expect(s.notifier.send).toHaveBeenCalledTimes(1);
    },
  );

  it('rechecks the trigger after native reads so an expired event does not become immediate', async () => {
    const s = setup();
    const timed = event();
    await syncScheduledAlerts([timed], s.deps);
    s.notifier.scheduled.mockImplementationOnce(async () => {
      s.state.now = NOW + 2 * MINUTE;
      return [...s.pending.keys()];
    });
    expect(await syncScheduledAlerts([timed], s.deps)).toEqual({ sent: 0 });
    expect(s.pending.size).toBe(0);
    expect(s.notifier.send).toHaveBeenCalledTimes(1);
  });

  it('leaves unrelated scheduled IDs alone, including global-reset and other timed kinds', async () => {
    const s = setup();
    const unrelated = [
      'codex|global-reset',
      'a|renewal-soon',
      'another-feature',
      'unrelated|window-reset',
    ];
    for (const ruleId of unrelated) s.pending.set(ruleId, event({ ruleId }));
    await syncScheduledAlerts([event()], s.deps);
    await syncScheduledAlerts([], s.deps);
    expect([...s.pending.keys()]).toEqual(unrelated);
    expect(s.notifier.cancel.mock.calls).toEqual([['a|session|window-reset']]);
  });

  it('never sends immediate alerts or schedules unmanaged event kinds/identifiers', async () => {
    const s = setup();
    const ignored = [
      event({ ruleId: 'a|session|usage-over|0.8', kind: 'usage-over', at: undefined }),
      event({ ruleId: 'codex|global-reset', kind: 'global-reset', at: undefined }),
      event({ ruleId: 'a|renewal-soon', kind: 'renewal-soon' }),
      event({ ruleId: 'not-a-managed-reset-id' }),
    ];
    expect(await syncScheduledAlerts(ignored, s.deps)).toEqual({ sent: 0 });
    expect(s.notifier.send).not.toHaveBeenCalled();
    expect(s.pending.size).toBe(0);
  });

  it.each(['denied', 'undetermined'] as const)(
    'withdraws a still-desired reminder when permission becomes %s, then can schedule after grant',
    async (permission) => {
      const s = setup();
      const timed = event();
      await syncScheduledAlerts([timed], s.deps);
      s.pending.set('unrelated', event({ ruleId: 'unrelated' }));
      s.state.permission = permission;
      expect(await syncScheduledAlerts([timed], s.deps)).toEqual({ sent: 0 });
      expect([...s.pending.keys()]).toEqual(['unrelated']);
      expect(s.notifier.send).toHaveBeenCalledTimes(1);

      s.state.permission = 'granted';
      expect(await syncScheduledAlerts([timed], s.deps)).toEqual({ sent: 1 });
      expect(s.pending.get(timed.ruleId)).toEqual(timed);
    },
  );

  it('withdraws an empty desired schedule without reading permission', async () => {
    const s = setup();
    s.pending.set(event().ruleId, event());
    expect(await syncScheduledAlerts([], s.deps)).toEqual({ sent: 0 });
    expect(s.pending.size).toBe(0);
    expect(s.notifier.permission).not.toHaveBeenCalled();
  });

  it('fails closed on an unreadable permission and does not poison later syncs', async () => {
    const s = setup();
    await syncScheduledAlerts([event()], s.deps);
    const failure = new Error('permission unavailable');
    s.notifier.permission.mockRejectedValueOnce(failure);
    await expect(syncScheduledAlerts([event()], s.deps)).rejects.toBe(failure);
    expect(s.pending.size).toBe(0);
    expect(await syncScheduledAlerts([event()], s.deps)).toEqual({ sent: 1 });
  });

  it('retries native send/cancel failures without preventing other withdrawals', async () => {
    const s = setup();
    const a = event();
    const b = event({ ruleId: 'b|weekly|window-reset', accountId: 'b' });
    s.notifier.send.mockRejectedValueOnce(new Error('send failed'));
    expect(await syncScheduledAlerts([a], s.deps)).toEqual({ sent: 0 });
    expect(s.pending.size).toBe(0);
    expect(await syncScheduledAlerts([a, b], s.deps)).toEqual({ sent: 2 });
    s.notifier.cancel.mockRejectedValueOnce(new Error('cancel failed'));
    expect(await syncScheduledAlerts([], s.deps)).toEqual({ sent: 0 });
    expect([...s.pending.keys()]).toEqual([a.ruleId]);
    expect(await syncScheduledAlerts([], s.deps)).toEqual({ sent: 0 });
    expect(s.pending.size).toBe(0);
  });

  it('uses the last desired event when a stable identifier occurs more than once', async () => {
    const s = setup();
    const moved = event({ at: NOW + 2 * MINUTE });
    expect(await syncScheduledAlerts([event(), moved], s.deps)).toEqual({ sent: 1 });
    expect([...s.pending.values()]).toEqual([moved]);
  });

  it.each(['sync', 'dispatch'] as const)(
    'serializes a slow %s send with a newer withdrawal so the reminder cannot be resurrected',
    async (source) => {
      const s = setup();
      const started = deferred();
      const release = deferred();
      const send = s.notifier.send.getMockImplementation()!;
      s.notifier.send.mockImplementationOnce(async (e) => {
        started.resolve();
        await release.promise;
        await send(e);
      });
      const alerts = {
        hasFired: jest.fn(),
        markFired: jest.fn(),
      } as unknown as AlertRepo;
      const scheduling =
        source === 'sync'
          ? syncScheduledAlerts([event()], s.deps)
          : dispatchAlerts([event()], { ...s.deps, alerts });
      await started.promise;
      const withdrawing = syncScheduledAlerts([], s.deps);
      expect(s.notifier.scheduled).toHaveBeenCalledTimes(1);
      release.resolve();
      expect((await scheduling).sent).toBe(1);
      expect(await withdrawing).toEqual({ sent: 0 });
      expect(s.pending.size).toBe(0);
      expect(alerts.hasFired).not.toHaveBeenCalled();
      expect(alerts.markFired).not.toHaveBeenCalled();
    },
  );

  it('applies a newer schedule after an older withdrawal finishes', async () => {
    const s = setup();
    await syncScheduledAlerts([event()], s.deps);
    const started = deferred();
    const release = deferred();
    const cancel = s.notifier.cancel.getMockImplementation()!;
    s.notifier.cancel.mockImplementationOnce(async (id) => {
      started.resolve();
      await release.promise;
      await cancel(id);
    });
    const withdrawing = syncScheduledAlerts([], s.deps);
    await started.promise;
    const moved = event({ at: NOW + 2 * MINUTE });
    const scheduling = syncScheduledAlerts([moved], s.deps);
    release.resolve();
    expect(await withdrawing).toEqual({ sent: 0 });
    expect(await scheduling).toEqual({ sent: 1 });
    expect([...s.pending.values()]).toEqual([moved]);
  });
});
