import type { Notifier } from '@/alerts/dispatch';
import type { AlertEvent } from '@/alerts/evaluate';
import { reconcileAlertSchedules, withAlertScheduleLock } from '@/data/alert-schedules';
import { setAccountPaused } from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

const RESET = NOW.getTime() + 3_600_000;

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  await repos.accounts.create({
    id: 'a',
    providerId: 'codex',
    label: 'Work',
    authMethod: 'oauthPkce',
    createdAt: 1,
  });
  await repos.snapshots.save({
    providerId: 'codex',
    accountId: 'a',
    fetchedAt: NOW.toISOString(),
    status: { type: 'ok' },
    meters: [
      {
        id: 'session',
        label: '5-hour window',
        scope: { type: 'overall' },
        kind: { type: 'percent', used: 100 },
        resetsAt: new Date(RESET).toISOString(),
      },
    ],
  });
  const pending = new Map<string, AlertEvent>();
  const immediate: AlertEvent[] = [];
  const notifier: Notifier = {
    permission: async () => 'granted',
    send: async (event) => {
      if (event.at !== undefined) pending.set(event.ruleId, event);
      else immediate.push(event);
    },
    scheduled: async () => [...pending.keys()],
    cancel: async (id) => {
      pending.delete(id);
    },
  };
  return { repos, pending, immediate, notifier, now: () => NOW };
}

describe('local alert schedule reconciliation', () => {
  it('schedules future reminders without sending or marking immediate threshold alerts', async () => {
    const s = await setup();
    expect(await reconcileAlertSchedules(s)).toEqual({ sent: 1 });
    expect([...s.pending.keys()]).toEqual(['a|session|window-reset']);
    expect(s.immediate).toEqual([]);
    expect(
      await s.repos.alerts.hasFired(
        'a|session|usage-over|1',
        'a:session:' + new Date(RESET).toISOString(),
      ),
    ).toBe(false);
  });

  it.each(['global-off', 'reset-off', 'paused', 'removed', 'meter-off'] as const)(
    'withdraws an existing reminder after %s without another provider refresh',
    async (change) => {
      const s = await setup();
      await reconcileAlertSchedules(s);
      expect(s.pending.size).toBe(1);
      if (change === 'global-off') await s.repos.settings.setJson('alerts', { enabled: false });
      if (change === 'reset-off') await s.repos.settings.setJson('alerts', { windowReset: false });
      if (change === 'paused') await setAccountPaused(s.repos, 'a', true);
      if (change === 'removed') await s.repos.accounts.remove('a');
      if (change === 'meter-off')
        await s.repos.alerts.upsertRule({
          id: 'a|session|override',
          accountId: 'a',
          meterId: 'session',
          kind: 'usage-over',
          threshold: 1,
          enabled: false,
        });
      await reconcileAlertSchedules(s);
      expect(s.pending.size).toBe(0);
      expect(s.immediate).toEqual([]);
    },
  );

  it('reads the latest saved state inside the queue so an older send cannot undo a disable', async () => {
    const s = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const sending = new Promise<void>((resolve) => (entered = resolve));
    const send = s.notifier.send;
    s.notifier.send = async (event) => {
      entered();
      await gate;
      await send(event);
    };
    const first = reconcileAlertSchedules(s);
    await sending;
    await s.repos.settings.setJson('alerts', { enabled: false });
    const disabled = reconcileAlertSchedules(s);
    release();
    await Promise.all([first, disabled]);
    expect(s.pending.size).toBe(0);
  });

  it('releases the shared queue after a failed local operation', async () => {
    const s = await setup();
    await expect(
      withAlertScheduleLock(s.notifier, async () => {
        throw new Error('local read failed');
      }),
    ).rejects.toThrow('local read failed');
    await reconcileAlertSchedules(s);
    expect(s.pending.size).toBe(1);
  });
});
