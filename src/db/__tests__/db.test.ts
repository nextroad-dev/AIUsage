import { currentVersion, migrate, MIGRATIONS, type Migration } from '@/db/migrations';
import { createRepos, RAW_RETENTION_MS } from '@/db/repos';
import type { ManualAccountConfig } from '@/core/manual';
import type { Meter, UsageSnapshot } from '@/core/types';
import { memoryDriver } from '@/test-utils/sqlite';

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  return { db, repos: createRepos(db) };
}

const acct = (id: string, extra: object = {}) => ({
  id,
  providerId: 'openrouter',
  label: id,
  authMethod: 'apiKey' as const,
  createdAt: 1,
  ...extra,
});

const snap = (accountId: string, at: string, used: number): UsageSnapshot => ({
  providerId: 'openrouter',
  accountId,
  plan: 'Pro',
  fetchedAt: at,
  status: { type: 'ok' },
  meters: [
    {
      id: 'weekly',
      label: 'Weekly',
      kind: { type: 'percent', used },
      scope: { type: 'overall' },
      resetsAt: '2026-10-10T00:00:00.000Z',
    },
    {
      id: 'credits',
      label: 'Credits',
      kind: { type: 'balance', value: 7.5, unit: 'USD' },
      scope: { type: 'overall' },
    },
    {
      id: 'spend',
      label: 'Spend',
      kind: { type: 'amount', used: 2, limit: 5, unit: 'USD' },
      scope: { type: 'model', name: 'opus' },
    },
  ],
});

describe('migrations', () => {
  it('creates the schema from an empty database', async () => {
    const db = memoryDriver();
    expect(await currentVersion(db)).toBe(0);
    expect(await migrate(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    const tables = (
      await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")
    ).map((t) => t.name);
    for (const t of [
      'accounts',
      'snapshots',
      'meter_samples',
      'alert_rules',
      'alert_state',
      'manual_state',
      'settings',
    ]) {
      expect(tables).toContain(t);
    }
  });

  it('has strictly increasing unique migration versions', () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
  });

  it('adds renews_at when upgrading a v2 database created before that column existed', async () => {
    const db = memoryDriver();
    await migrate(
      db,
      MIGRATIONS.filter((m) => m.version <= 2),
    );
    expect(await currentVersion(db)).toBe(2);
    const columns = async () =>
      (await db.all<{ name: string }>('PRAGMA table_info(snapshots)')).map((c) => c.name);
    expect(await columns()).not.toContain('renews_at');
    expect(await migrate(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    expect(await columns()).toContain('renews_at');
  });

  it('succeeds when upgrading a v2 database that already has renews_at', async () => {
    const db = memoryDriver();
    await migrate(
      db,
      MIGRATIONS.filter((m) => m.version <= 2),
    );
    await db.exec('ALTER TABLE snapshots ADD COLUMN renews_at INTEGER;');
    expect(await migrate(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    const columns = (await db.all<{ name: string }>('PRAGMA table_info(snapshots)')).map(
      (c) => c.name,
    );
    expect(columns.filter((name) => name === 'renews_at')).toHaveLength(1);
  });

  it('rejects duplicate migration versions', async () => {
    await expect(migrate(memoryDriver(), [MIGRATIONS[0], { ...MIGRATIONS[0] }])).rejects.toThrow(
      /duplicate migration version/,
    );
  });

  it('is idempotent', async () => {
    const db = memoryDriver();
    await migrate(db);
    await migrate(db);
    expect(await currentVersion(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
  });

  it('upgrades an older database without losing data and applies only pending steps', async () => {
    const db = memoryDriver();
    await migrate(db, MIGRATIONS.slice(0, 1)); // an app that only knew v1
    await createRepos(db).accounts.create(acct('a1'));
    const next: Migration = {
      version: 99,
      sql: 'ALTER TABLE accounts ADD COLUMN note TEXT;',
    };
    await migrate(db, [...MIGRATIONS, next]);
    expect(await currentVersion(db)).toBe(99);
    expect((await createRepos(db).accounts.get('a1'))?.label).toBe('a1');
    // re-running must not re-apply anything (would fail on duplicate column / table)
    await expect(migrate(db, [...MIGRATIONS, next])).resolves.toBe(99);
  });

  it('rolls back a failing migration and keeps the old version', async () => {
    const db = memoryDriver();
    await migrate(db);
    const bad: Migration = {
      version: 99,
      sql: 'CREATE TABLE ok_table (a); SELECT * FROM does_not_exist;',
    };
    await expect(migrate(db, [...MIGRATIONS, bad])).rejects.toThrow();
    expect(await currentVersion(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    const t = await db.first("SELECT name FROM sqlite_master WHERE name='ok_table'");
    expect(t).toBeNull();
  });

  it('refuses to open a database from a newer app', async () => {
    const db = memoryDriver();
    await migrate(db);
    await db.exec('PRAGMA user_version = 99');
    await expect(migrate(db)).rejects.toThrow(/newer/);
  });
});

describe('accounts', () => {
  it('creates, lists in order, renames and stores manual config', async () => {
    const { repos } = await setup();
    const manual: ManualAccountConfig = { planName: 'Max', meters: [] };
    await repos.accounts.create(acct('a', { region: 'cn' }));
    await repos.accounts.create(acct('b', { manual, authMethod: 'manual' }));
    expect((await repos.accounts.list()).map((a) => a.id)).toEqual(['a', 'b']);
    await repos.accounts.rename('a', 'Work');
    expect(await repos.accounts.get('a')).toMatchObject({
      label: 'Work',
      region: 'cn',
      sortOrder: 0,
    });
    expect((await repos.accounts.get('b'))?.manual).toEqual(manual);
  });

  it('rejects duplicate ids', async () => {
    const { repos } = await setup();
    await repos.accounts.create(acct('a'));
    await expect(repos.accounts.create(acct('a'))).rejects.toThrow();
  });

  it('remove deletes everything derived from the account, and only that', async () => {
    const { repos, db } = await setup();
    for (const id of ['a', 'b']) {
      await repos.accounts.create(acct(id));
      await repos.snapshots.save(snap(id, '2026-10-06T00:00:00.000Z', 10));
      await repos.manual.set(id, 'weekly', 5, '2026-10-06T00:00:00.000Z');
      await repos.alerts.upsertRule({
        id: `r-${id}`,
        accountId: id,
        meterId: 'weekly',
        kind: 'usage-over',
        threshold: 0.8,
        enabled: true,
      });
      await repos.alerts.markFired(`r-${id}`, 'c1', 1);
    }
    await repos.accounts.remove('a');
    for (const t of ['snapshots', 'meter_samples', 'manual_state', 'alert_rules']) {
      const rows = await db.all<{ account_id: string }>(`SELECT DISTINCT account_id FROM ${t}`);
      expect(rows.map((r) => r.account_id)).toEqual(['b']);
    }
    expect((await db.all('SELECT * FROM alert_state')).length).toBe(1);
    expect(await repos.accounts.get('a')).toBeNull();
  });

  it('clearHistory drops usage history and alert state but keeps the account, rules and settings', async () => {
    const { repos, db } = await setup();
    await repos.accounts.create(acct('a', { region: 'intl' }));
    await repos.accounts.rename('a', 'Work');
    await repos.settings.setJson('favorite:a', true);
    const rule = {
      id: 'r-a',
      accountId: 'a',
      meterId: 'weekly',
      kind: 'usage-over' as const,
      threshold: 0.8,
      enabled: true,
    };
    await repos.snapshots.save(snap('a', '2026-10-06T00:00:00.000Z', 10));
    await repos.manual.set('a', 'weekly', 5, '2026-10-06T00:00:00.000Z');
    await repos.alerts.upsertRule(rule);
    await repos.alerts.markFired('r-a', 'c1', 100);
    await repos.alerts.markFired('a|weekly|usage-over|0.8', 'a:weekly:none', 100);
    await repos.alerts.markFired('codex|global-reset', 'codex:global-reset:1', 100);
    await repos.health.recordSuccess('a', 100);
    await repos.accounts.create(acct('b'));
    await repos.snapshots.save(snap('b', '2026-10-06T00:00:00.000Z', 10));
    await repos.manual.set('b', 'weekly', 5, '2026-10-06T00:00:00.000Z');
    await repos.alerts.upsertRule({ ...rule, id: 'r-b', accountId: 'b' });
    await repos.alerts.markFired('r-b', 'c1', 100);
    await repos.alerts.markFired('b|weekly|usage-over|0.8', 'b:weekly:none', 100);

    await repos.accounts.clearHistory('a');

    expect(await repos.accounts.get('a')).toMatchObject({
      id: 'a',
      label: 'Work',
      region: 'intl',
      sortOrder: 0,
    });
    expect(await repos.settings.getJson('favorite:a', false)).toBe(true);
    expect(await repos.alerts.rules('a')).toEqual([rule]);
    expect(await repos.health.get('a')).toMatchObject({
      statusType: 'ok',
      lastSuccessAt: 100,
    });
    expect(await repos.snapshots.latest('a', 'openrouter')).toBeNull();
    expect(await repos.manual.get('a')).toEqual({});
    expect(await repos.alerts.hasFired('r-a', 'c1')).toBe(false);
    expect(await repos.alerts.hasFired('a|weekly|usage-over|0.8', 'a:weekly:none')).toBe(false);
    expect(await db.all('SELECT * FROM meter_samples WHERE account_id = ?', ['a'])).toEqual([]);
    // global reset and another account's history/alert state stay untouched
    expect(await repos.alerts.hasFired('codex|global-reset', 'codex:global-reset:1')).toBe(true);
    expect(await repos.snapshots.latest('b', 'openrouter')).not.toBeNull();
    expect(await repos.manual.get('b')).toHaveProperty('weekly');
    expect(await repos.alerts.hasFired('r-b', 'c1')).toBe(true);
    expect(await repos.alerts.hasFired('b|weekly|usage-over|0.8', 'b:weekly:none')).toBe(true);
  });
});

describe('snapshots', () => {
  it('round-trips every meter kind, scope and reset time', async () => {
    const { repos } = await setup();
    const s = snap('a', '2026-10-06T00:00:00.000Z', 42);
    await repos.snapshots.save(s);
    expect(await repos.snapshots.latest('a', 'openrouter')).toEqual(s);
  });

  it('keeps the plan renewal date', async () => {
    const { repos } = await setup();
    await repos.snapshots.save({
      ...snap('a', '2026-10-06T00:00:00.000Z', 42),
      renewsAt: '2026-11-01T00:00:00.000Z',
    });
    expect((await repos.snapshots.latest('a', 'openrouter'))?.renewsAt).toBe(
      '2026-11-01T00:00:00.000Z',
    );
  });

  it('returns the samples of the current reset cycle only, as used fractions', async () => {
    const { repos } = await setup();
    const cycle = (at: string, used: number, resetsAt: string) => {
      const s = snap('a', at, used);
      return {
        ...s,
        meters: s.meters.map((m) => (m.id === 'weekly' ? { ...m, resetsAt } : m)),
      };
    };
    await repos.snapshots.save(cycle('2026-10-01T00:00:00.000Z', 90, '2026-10-03T00:00:00.000Z'));
    await repos.snapshots.save(cycle('2026-10-05T00:00:00.000Z', 20, '2026-10-10T00:00:00.000Z'));
    // a provider reporting "seconds until reset" drifts a little between fetches
    await repos.snapshots.save(cycle('2026-10-06T00:00:00.000Z', 40, '2026-10-10T00:02:00.000Z'));
    const latest = (await repos.snapshots.latest('a', 'openrouter'))!;
    const samples = await repos.snapshots.cycleSamples('a', latest.meters);
    expect(samples.weekly).toEqual([
      { at: Date.parse('2026-10-05T00:00:00.000Z'), used: 0.2 },
      { at: Date.parse('2026-10-06T00:00:00.000Z'), used: 0.4 },
    ]);
    const weekly = latest.meters.find((m) => m.id === 'weekly')!;
    expect(await repos.snapshots.meterHistory('a', weekly)).toEqual([
      { at: Date.parse('2026-10-05T00:00:00.000Z'), value: 20 },
      { at: Date.parse('2026-10-06T00:00:00.000Z'), value: 40 },
    ]);
  });

  it('isolates burn samples by account, meter, scope, kind, unit and unlimited status in one read', async () => {
    const { repos, db } = await setup();
    const at = Date.parse('2026-10-06T12:00:00.000Z');
    const earlier = at - 86_400_000;
    const balance: Meter = {
      id: 'credits',
      label: 'Credits',
      kind: { type: 'balance', value: 30, unit: 'USD' },
      scope: { type: 'overall' },
    };
    const spend: Meter = {
      id: 'spend',
      label: 'Spend',
      kind: { type: 'amount', used: 20, unit: 'USD' },
      scope: { type: 'model', name: 'opus' },
    };
    const history: Meter[] = [
      { ...balance, kind: { type: 'balance', value: 35, unit: 'USD' } },
      { ...balance, kind: { type: 'balance', value: 350, unit: 'CNY' } },
      { ...balance, kind: { type: 'balance', value: 350, unit: 'points' } },
      { ...balance, kind: { type: 'amount', used: 0, unit: 'USD' } },
      { ...balance, scope: { type: 'model', name: 'opus' } },
      { ...balance, id: 'other' },
      { ...spend, kind: { type: 'amount', used: 10, unit: 'USD' } },
      { ...spend, kind: { type: 'amount', used: 1, unit: 'EUR' } },
      { ...spend, kind: { type: 'amount', used: 1, limit: 100, unit: 'USD' } },
      { ...spend, kind: { type: 'balance', value: 1, unit: 'USD' } },
      { ...spend, scope: { type: 'overall' } },
    ];
    for (const accountId of ['a', 'other-account']) {
      await repos.snapshots.save({
        providerId: 'openrouter',
        accountId,
        fetchedAt: new Date(earlier).toISOString(),
        status: { type: 'ok' },
        meters: history,
      });
    }
    await repos.snapshots.save({
      providerId: 'openrouter',
      accountId: 'a',
      fetchedAt: new Date(at).toISOString(),
      status: { type: 'ok' },
      meters: [balance, spend],
    });
    const all = jest.spyOn(db, 'all');
    expect(await repos.snapshots.recentMeterSamples('a', [balance, spend], 7, at)).toEqual({
      credits: [
        { at: earlier, value: 35 },
        { at, value: 30 },
      ],
      'spend:opus': [
        { at: earlier, value: 10 },
        { at, value: 20 },
      ],
    });
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('bounds the burn sampling window on both sides of the observation time', async () => {
    const { repos } = await setup();
    const at = Date.parse('2026-10-06T12:00:00.000Z');
    const current = snap('a', new Date(at).toISOString(), 42);
    for (const daysAfter of [-8, -7, -1, 0, 1]) {
      await repos.snapshots.save({
        ...current,
        fetchedAt: new Date(at + daysAfter * 86_400_000).toISOString(),
      });
    }
    expect(await repos.snapshots.recentMeterSamples('a', current.meters, 7, at)).toEqual({
      credits: [-7, -1, 0].map((daysAfter) => ({
        at: at + daysAfter * 86_400_000,
        value: 7.5,
      })),
    });
  });

  it.each([NaN, Infinity, -Infinity, Number.MAX_VALUE])(
    'skips burn-history queries for an invalid observation time (%s)',
    async (at) => {
      const { repos, db } = await setup();
      const all = jest.spyOn(db, 'all');
      const current = snap('a', '2026-10-06T12:00:00.000Z', 42);
      expect(await repos.snapshots.recentMeterSamples('a', current.meters, 7, at)).toEqual({});
      expect(all).not.toHaveBeenCalled();
    },
  );

  it('prefers the latest snapshot with data over a newer failure', async () => {
    const { repos } = await setup();
    await repos.snapshots.save(snap('a', '2026-10-06T00:00:00.000Z', 10));
    await repos.snapshots.save({
      providerId: 'openrouter',
      accountId: 'a',
      fetchedAt: '2026-10-06T01:00:00.000Z',
      meters: [],
      status: { type: 'error', message: 'boom' },
    });
    expect((await repos.snapshots.latest('a', 'openrouter'))?.status).toEqual({
      type: 'ok',
    });
    // only failures stored -> returns the failure so the UI can show it
    await repos.snapshots.save({
      providerId: 'x',
      accountId: 'only-fail',
      fetchedAt: '2026-10-06T01:00:00.000Z',
      meters: [],
      status: { type: 'error', message: 'boom' },
    });
    expect((await repos.snapshots.latest('only-fail', 'x'))?.status).toEqual({
      type: 'error',
      message: 'boom',
    });
    expect(await repos.snapshots.latest('nobody', 'x')).toBeNull();
  });

  it('prune keeps recent data and thins old samples to one per hour', async () => {
    const { repos, db } = await setup();
    const now = Date.parse('2027-03-01T00:00:00.000Z');
    const old = now - RAW_RETENTION_MS - 10 * 86_400_000;
    const hourStart = Math.floor(old / 3_600_000) * 3_600_000;
    for (const minute of [1, 20, 40]) {
      await repos.snapshots.save(
        snap('a', new Date(hourStart + minute * 60_000).toISOString(), minute),
      );
    }
    await repos.snapshots.save(snap('a', new Date(hourStart + 3_700_000).toISOString(), 99)); // next hour
    await repos.snapshots.save(snap('a', new Date(now - 3_600_000).toISOString(), 77)); // recent
    const before = (await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM meter_samples'))!.n;
    const res = await repos.snapshots.prune(now);
    const after = (await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM meter_samples'))!.n;
    expect(before - after).toBe(res.samplesDeleted);
    // 2 old hours + 1 recent snapshot, 3 meters each
    expect(after).toBe(9);
    expect(res.snapshotsDeleted).toBe(2);
    const kept = await db.all<{ value: number }>(
      `SELECT value FROM meter_samples WHERE meter_id = 'weekly' ORDER BY fetched_at`,
    );
    expect(kept.map((r) => r.value)).toEqual([40, 99, 77]); // last sample of the first hour wins
  });
});

describe('batched account metadata', () => {
  it('reads all requested health rows in bounded batches with get-equivalent values', async () => {
    const { db, repos } = await setup();
    const ids = Array.from({ length: 1001 }, (_, i) => `account:${i}`);
    for (const id of ids) await repos.health.recordSuccess(id, 100);
    await repos.health.recordFailure(ids[0], 200, {
      statusType: 'authExpired',
      kind: 'auth',
      message: 'expired',
      countsAsFailure: true,
      retryAfterMs: 300,
    });
    await repos.health.recordSuccess('not-requested', 999);
    const all = jest.spyOn(db, 'all');
    const result = await repos.health.getMany([...ids, ids[0], 'missing']);
    expect(result.size).toBe(ids.length);
    expect(result.get('not-requested')).toBeUndefined();
    expect(result.get('missing')).toBeUndefined();
    for (const id of [ids[0], ids[400], ids[1000]]) {
      expect(result.get(id)).toEqual(await repos.health.get(id));
    }
    expect(all).toHaveBeenCalledTimes(3);
    expect(all.mock.calls.every(([, params]) => params!.length <= 400)).toBe(true);
    all.mockClear();
    expect(await repos.health.getMany([])).toEqual(new Map());
    expect(all).not.toHaveBeenCalled();
  });

  it('preserves JSON fallback, null and exact keys without exceeding legacy SQLite limits', async () => {
    const { db, repos } = await setup();
    const keys = Array.from({ length: 1001 }, (_, i) => `favorite:${i}`);
    for (const key of keys) await repos.settings.setJson(key, true);
    await repos.settings.set('bad', '{not-json');
    await repos.settings.setJson('null', null);
    await repos.settings.setJson('favorite:%_?', false);
    await repos.settings.setJson('not-requested', true);
    const requested = [...keys, 'bad', 'null', 'favorite:%_?', 'missing'];
    const all = jest.spyOn(db, 'all');
    const result = await repos.settings.getJsonMany<boolean | null>([...requested, keys[0]], false);
    expect(result.size).toBe(requested.length);
    expect(result.get('not-requested')).toBeUndefined();
    for (const key of requested) {
      expect(result.get(key)).toEqual(await repos.settings.getJson<boolean | null>(key, false));
    }
    expect(all).toHaveBeenCalledTimes(3);
    expect(all.mock.calls.every(([, params]) => params!.length <= 400)).toBe(true);
    all.mockClear();
    expect(await repos.settings.getJsonMany([], false)).toEqual(new Map());
    expect(all).not.toHaveBeenCalled();
  });

  it('propagates database failures instead of silently omitting metadata', async () => {
    const { db, repos } = await setup();
    jest.spyOn(db, 'all').mockRejectedValue(new Error('read failed'));
    await expect(repos.health.getMany(['a'])).rejects.toThrow('read failed');
    await expect(repos.settings.getJsonMany(['favorite:a'], false)).rejects.toThrow('read failed');
  });
});

describe('manual state, alerts, settings', () => {
  it('manual state upserts', async () => {
    const { repos } = await setup();
    await repos.manual.set('a', 'weekly', 5, '2026-10-06T00:00:00.000Z');
    await repos.manual.set('a', 'weekly', 9, '2026-10-06T01:00:00.000Z');
    expect(await repos.manual.get('a')).toEqual({
      weekly: { used: 9, recordedAt: '2026-10-06T01:00:00.000Z' },
    });
  });

  it('alert fires once per cycle and re-arms on a new cycle', async () => {
    const { repos } = await setup();
    expect(await repos.alerts.markFired('r', 'cycle-1', 100)).toBe(true);
    expect(await repos.alerts.markFired('r', 'cycle-1', 200)).toBe(false);
    expect(await repos.alerts.hasFired('r', 'cycle-1')).toBe(true);
    expect(await repos.alerts.markFired('r', 'cycle-2', 300)).toBe(true);
    expect(await repos.alerts.pruneState(250)).toBe(1);
    expect(await repos.alerts.hasFired('r', 'cycle-1')).toBe(false);
  });

  it('clears only the requested firing record', async () => {
    const { repos } = await setup();
    await repos.alerts.markFired('r1', 'c1', 100);
    await repos.alerts.markFired('r1', 'c2', 100);
    await repos.alerts.markFired('r2', 'c1', 100);
    await repos.alerts.clearFired('r1', 'c1');
    expect(await repos.alerts.hasFired('r1', 'c1')).toBe(false);
    expect(await repos.alerts.hasFired('r1', 'c2')).toBe(true);
    expect(await repos.alerts.hasFired('r2', 'c1')).toBe(true);
  });

  it('rules upsert, list and delete with their state', async () => {
    const { repos } = await setup();
    const rule = {
      id: 'r1',
      accountId: 'a',
      meterId: 'weekly',
      model: 'opus',
      kind: 'usage-over' as const,
      threshold: 0.8,
      enabled: true,
    };
    await repos.alerts.upsertRule(rule);
    await repos.alerts.upsertRule({ ...rule, threshold: 0.9, enabled: false });
    expect(await repos.alerts.rules('a')).toEqual([{ ...rule, threshold: 0.9, enabled: false }]);
    await repos.alerts.markFired('r1', 'c', 1);
    await repos.alerts.deleteRule('r1');
    expect(await repos.alerts.rules()).toEqual([]);
    expect(await repos.alerts.hasFired('r1', 'c')).toBe(false);
  });

  it('settings round-trip with JSON fallback', async () => {
    const { repos } = await setup();
    expect(await repos.settings.get('x')).toBeNull();
    await repos.settings.setJson('x', { a: 1 });
    expect(await repos.settings.getJson('x', null)).toEqual({ a: 1 });
    await repos.settings.set('bad', '{not json');
    expect(await repos.settings.getJson('bad', 'fallback')).toBe('fallback');
  });
});
