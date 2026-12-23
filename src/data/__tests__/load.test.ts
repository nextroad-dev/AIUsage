import type { Meter } from '@/core/types';
import { loadView, loadViews } from '@/data/load';
import { newId } from '@/data/ids';
import { setAccountPaused, setManualRenewal, setPrice } from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { setRelayMeta } from '@/providers/relay/meta';
import { loadSnapshot } from '@/refresh/refresh-account';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

describe('loadViews', () => {
  async function setup() {
    const db = memoryDriver();
    await migrate(db);
    return createRepos(db);
  }

  async function setupBurnAccount() {
    const repos = await setup();
    await repos.accounts.create({
      id: 'burn',
      providerId: 'poe',
      label: 'Burn',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    const save = (at: number, meters: Meter[]) =>
      repos.snapshots.save({
        providerId: 'poe',
        accountId: 'burn',
        fetchedAt: new Date(at).toISOString(),
        status: { type: 'ok' },
        meters,
      });
    return { repos, save };
  }

  it('combines accounts, provider metadata, snapshots and health', async () => {
    const repos = await setup();
    await repos.accounts.create({
      id: 'a',
      providerId: 'poe',
      label: 'Poe',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    await repos.snapshots.save({
      providerId: 'poe',
      accountId: 'a',
      fetchedAt: NOW.toISOString(),
      status: { type: 'ok' },
      meters: [
        {
          id: 'points',
          label: 'Points',
          kind: { type: 'balance', value: 5, unit: 'points' },
          scope: { type: 'overall' },
        },
      ],
    });
    await repos.health.recordSuccess('a', NOW.getTime());
    await repos.accounts.create({
      id: 'm',
      providerId: 'claude',
      label: 'Claude',
      authMethod: 'manual',
      createdAt: 2,
      manual: {
        planName: 'Pro',
        meters: [
          {
            id: 'weekly',
            label: 'Weekly',
            window: { type: 'weekly' },
            anchor: '2026-10-01T00:00:00Z',
            unit: '%',
            percent: true,
          },
        ],
      },
    });
    const views = await loadViews(repos, NOW);
    expect(views.map((v) => [v.account.id, v.source, v.meta?.name])).toEqual([
      ['a', 'auto', 'OpenRouter'.length ? 'Poe' : ''],
      ['m', 'legacy', 'Claude / Claude Code'],
    ]);
    expect(views[0].health?.statusType).toBe('ok');
    expect(views[1].snapshot?.meters[0].resetsAt).toBe('2026-10-08T00:00:00.000Z');
    expect(views[1].health).toBeNull();
    expect((await loadView(repos, 'm', NOW))?.account.id).toBe('m');
    expect(await loadView(repos, 'nope', NOW)).toBeNull();
  });

  it('attaches prices, manual renewals, paused state and enabled spend caps', async () => {
    const repos = await setup();
    for (const id of ['a', 'b']) {
      await repos.accounts.create({
        id,
        providerId: 'poe',
        label: id,
        authMethod: 'apiKey',
        createdAt: 1,
      });
    }
    await setPrice(repos, 'a', {
      amount: 120,
      currency: 'USD',
      cycle: 'yearly',
    });
    await setManualRenewal(repos, 'a', '2026-11-01T12:00:00.000Z');
    await setAccountPaused(repos, 'a', true);
    await repos.alerts.upsertRule({
      id: 'cap',
      accountId: 'a',
      meterId: 'spend',
      model: 'opus',
      kind: 'spend-over',
      threshold: 25,
      enabled: true,
    });
    await repos.alerts.upsertRule({
      id: 'off',
      accountId: 'a',
      meterId: 'off',
      kind: 'spend-over',
      threshold: 5,
      enabled: false,
    });
    await repos.alerts.upsertRule({
      id: 'low',
      accountId: 'a',
      meterId: 'credits',
      kind: 'balance-low',
      threshold: 3,
      enabled: true,
    });
    await repos.alerts.upsertRule({
      id: 'other',
      accountId: 'b',
      meterId: 'spend',
      kind: 'spend-over',
      threshold: 9,
      enabled: true,
    });

    const views = await loadViews(repos, NOW);
    const a = views.find((v) => v.account.id === 'a')!;
    const b = views.find((v) => v.account.id === 'b')!;
    expect(a.price).toEqual({ amount: 120, currency: 'USD', cycle: 'yearly' });
    expect(a.manualRenewsAt).toBe('2026-11-01T12:00:00.000Z');
    expect(a.paused).toBe(true);
    expect(a.spendCaps).toEqual({ 'spend:opus': 25 });
    expect(b.manualRenewsAt).toBeUndefined();
    expect(b.paused).toBe(false);
    expect(b.spendCaps).toEqual({ spend: 9 });
    expect(await loadView(repos, 'a', NOW)).toEqual(a);
    expect(await loadView(repos, 'b', NOW)).toEqual(b);
  });

  it('loads only the requested account and its account-scoped data', async () => {
    const repos = await setup();
    for (const id of ['target', 'unrelated']) {
      await repos.accounts.create({
        id,
        providerId: 'poe',
        label: id,
        authMethod: 'apiKey',
        createdAt: 1,
      });
      await repos.snapshots.save({
        providerId: 'poe',
        accountId: id,
        fetchedAt: NOW.toISOString(),
        status: { type: 'ok' },
        meters: [
          {
            id: 'credits',
            label: 'Credits',
            scope: { type: 'overall' },
            kind: { type: 'balance', value: 20, unit: 'USD' },
          },
        ],
      });
      await repos.settings.setJson(`favorite:${id}`, true);
    }
    const expected = (await loadViews(repos, NOW))[0];
    const list = jest.spyOn(repos.accounts, 'list').mockRejectedValue(new Error('no full scan'));
    const get = jest.spyOn(repos.accounts, 'get');
    const latest = jest.spyOn(repos.snapshots, 'latest');
    const health = jest.spyOn(repos.health, 'get');
    const cycles = jest.spyOn(repos.snapshots, 'cycleSamples');
    const recent = jest.spyOn(repos.snapshots, 'recentMeterSamples');
    const rules = jest.spyOn(repos.alerts, 'rules');
    const settings = jest.spyOn(repos.settings, 'getJson');
    expect(await loadView(repos, 'target', NOW)).toEqual(expected);
    expect(list).not.toHaveBeenCalled();
    expect(get.mock.calls).toEqual([['target']]);
    expect(latest.mock.calls).toEqual([['target', 'poe']]);
    expect(health.mock.calls).toEqual([['target']]);
    expect(cycles.mock.calls.map(([id]) => id)).toEqual(['target']);
    expect(recent.mock.calls.map(([id]) => id)).toEqual(['target']);
    expect(rules.mock.calls).toEqual([['target']]);
    expect(settings.mock.calls.filter(([key]) => key.startsWith('favorite:'))).toEqual([
      ['favorite:target', false],
    ]);
  });

  it('returns null for a missing account without reading settings, snapshots or health', async () => {
    const repos = await setup();
    const get = jest.spyOn(repos.accounts, 'get');
    const list = jest.spyOn(repos.accounts, 'list');
    const latest = jest.spyOn(repos.snapshots, 'latest');
    const health = jest.spyOn(repos.health, 'get');
    const settings = jest.spyOn(repos.settings, 'getJson');
    const rules = jest.spyOn(repos.alerts, 'rules');
    expect(await loadView(repos, 'missing', NOW)).toBeNull();
    expect(get.mock.calls).toEqual([['missing']]);
    for (const spy of [list, latest, health, settings, rules]) expect(spy).not.toHaveBeenCalled();
  });

  it('keeps legacy fallbacks frozen and identical to loadSnapshot', async () => {
    const repos = await setup();
    for (const id of ['recorded', 'anchor', 'created', 'stored', 'session']) {
      await repos.accounts.create({
        id,
        providerId: 'claude',
        label: id,
        authMethod: id === 'session' ? 'webviewSession' : 'manual',
        createdAt: Date.parse('2026-09-01T00:00:00.000Z'),
        ...(id === 'session'
          ? {}
          : {
              manual: {
                planName: 'Pro',
                meters:
                  id === 'created'
                    ? []
                    : [
                        {
                          id: 'weekly',
                          label: 'Weekly',
                          window: { type: 'weekly' as const },
                          anchor: '2026-10-01T00:00:00.000Z',
                          unit: '%',
                          percent: true,
                        },
                      ],
              },
            }),
      });
      await repos.health.recordSuccess(id, NOW.getTime());
    }
    await repos.manual.set('recorded', 'weekly', 25, '2026-10-03T12:00:00.000Z');
    await repos.snapshots.save({
      providerId: 'claude',
      accountId: 'stored',
      fetchedAt: '2026-09-15T00:00:00.000Z',
      status: { type: 'manual' },
      meters: [],
    });
    const future = new Date('2030-01-01T00:00:00.000Z');
    const views = await loadViews(repos, future);
    for (const view of views) {
      expect(view.snapshot).toEqual(await loadSnapshot(repos, view.account.id, future));
      expect(await loadView(repos, view.account.id, future)).toEqual(view);
      expect(view.source).toBe('legacy');
      expect(view.health).toBeNull();
      expect(view.forecasts).toBeUndefined();
      expect(view.burnStats).toBeUndefined();
    }
    expect(views.map((v) => v.snapshot?.fetchedAt)).toEqual([
      '2026-10-03T12:00:00.000Z',
      '2026-10-01T00:00:00.000Z',
      '2026-09-01T00:00:00.000Z',
      '2026-09-15T00:00:00.000Z',
      undefined,
    ]);
  });

  it('attaches relay diagnostics to the matching account view', async () => {
    const repos = await setup();
    await repos.accounts.create({
      id: 'r',
      providerId: 'relay',
      label: 'My Relay',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    await setRelayMeta(repos, 'r', {
      type: 'new-api',
      version: 'v1.0.0',
      latencyMs: 42,
      checkedAt: NOW.getTime(),
    });
    const views = await loadViews(repos, NOW);
    expect(views[0].relayMeta).toEqual({
      type: 'new-api',
      version: 'v1.0.0',
      latencyMs: 42,
      checkedAt: NOW.getTime(),
    });
  });

  it('computes burn stats for automatic balance and unlimited spend meters only', async () => {
    const repos = await setup();
    await repos.accounts.create({
      id: 'a',
      providerId: 'poe',
      label: 'Poe',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    const meters = [
      {
        id: 'credits',
        label: 'Credits',
        kind: { type: 'balance' as const, value: 40, unit: 'USD' },
        scope: { type: 'overall' as const },
      },
      {
        id: 'spend',
        label: 'Spend',
        kind: { type: 'amount' as const, used: 20, unit: 'USD' },
        scope: { type: 'overall' as const },
      },
    ];
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
    await repos.snapshots.save({
      providerId: 'poe',
      accountId: 'a',
      fetchedAt: twoDaysAgo,
      status: { type: 'ok' },
      meters: [
        { ...meters[0], kind: { type: 'balance', value: 60, unit: 'USD' } },
        { ...meters[1], kind: { type: 'amount', used: 5, unit: 'USD' } },
      ],
    });
    await repos.snapshots.save({
      providerId: 'poe',
      accountId: 'a',
      fetchedAt: NOW.toISOString(),
      status: { type: 'ok' },
      meters,
    });
    await repos.accounts.create({
      id: 'm',
      providerId: 'claude',
      label: 'Claude',
      authMethod: 'manual',
      createdAt: 2,
      manual: { planName: 'Pro', meters: [] },
    });
    await repos.snapshots.save({
      providerId: 'claude',
      accountId: 'm',
      fetchedAt: NOW.toISOString(),
      status: { type: 'ok' },
      meters: [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value: 10, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ],
    });

    const views = await loadViews(repos, NOW);
    const a = views.find((v) => v.account.id === 'a')!;
    const m = views.find((v) => v.account.id === 'm')!;
    expect(a.burnStats?.credits).toMatchObject({
      dailyAvg: 10,
      daysLeft: 4,
      unit: 'USD',
    });
    expect(a.burnStats?.spend).toMatchObject({ dailyAvg: 7.5, unit: 'USD' });
    expect(a.burnStats?.spend?.daysLeft).toBeUndefined();
    expect(m.source).toBe('legacy');
    expect(m.burnStats).toBeUndefined();
  });

  it('keeps the observed seven-day burn stable across local reloads, top-ups and resets', async () => {
    const { repos, save } = await setupBurnAccount();
    const observedAt = new Date(2026, 9, 6, 12).getTime();
    const day = 86_400_000;
    for (const sample of [
      { daysAgo: 8, balance: 1_000, spend: 0 }, // outside the observed seven-day window
      { daysAgo: 7, balance: 100, spend: 20 },
      { daysAgo: 5, balance: 80, spend: 40 }, // 20 spent
      { daysAgo: 4, balance: 130, spend: 0 }, // top-up / reset, neither is spend
      { daysAgo: 0, balance: 90, spend: 40 }, // 40 spent
    ]) {
      await save(observedAt - sample.daysAgo * day, [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value: sample.balance, unit: 'USD' },
          scope: { type: 'overall' },
        },
        {
          id: 'spend',
          label: 'Spend',
          kind: { type: 'amount', used: sample.spend, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ]);
    }
    const recent = jest.spyOn(repos.snapshots, 'recentMeterSamples');
    const fresh = (await loadView(repos, 'burn', new Date(observedAt)))!;
    expect(fresh.burnStats).toEqual({
      credits: { todayBurn: 40, dailyAvg: 60 / 7, daysLeft: 10.5, unit: 'USD' },
      spend: { todayBurn: 40, dailyAvg: 60 / 7, unit: 'USD' },
    });
    const sameDay = (await loadViews(repos, new Date(observedAt + 3_600_000)))[0];
    expect(sameDay.burnStats).toEqual(fresh.burnStats);
    const trailing = {
      credits: { dailyAvg: 60 / 7, daysLeft: 10.5, unit: 'USD' },
      spend: { dailyAvg: 60 / 7, unit: 'USD' },
    };
    for (const daysLater of [1, 6, 30]) {
      const now = new Date(observedAt + daysLater * day);
      expect((await loadView(repos, 'burn', now))?.burnStats).toEqual(trailing);
      expect((await loadViews(repos, now))[0].burnStats).toEqual(trailing);
    }
    expect(recent).toHaveBeenCalled();
    expect(
      recent.mock.calls.every(
        ([id, , days, at]) => id === 'burn' && days === 7 && at === observedAt,
      ),
    ).toBe(true);
  });

  it.each(['CNY', 'points'])('isolates burn history when the unit changes to %s', async (unit) => {
    const { repos, save } = await setupBurnAccount();
    for (const sample of [
      { daysAgo: 3, balance: 1_000, spend: 0, unit: 'USD' },
      { daysAgo: 1, balance: 60, spend: 100, unit },
      { daysAgo: 0, balance: 30, spend: 110, unit },
    ]) {
      await save(NOW.getTime() - sample.daysAgo * 86_400_000, [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value: sample.balance, unit: sample.unit },
          scope: { type: 'overall' },
        },
        {
          id: 'spend',
          label: 'Spend',
          kind: { type: 'amount', used: sample.spend, unit: sample.unit },
          scope: { type: 'overall' },
        },
      ]);
    }
    expect((await loadView(repos, 'burn', NOW))?.burnStats).toEqual({
      credits: { todayBurn: 30, dailyAvg: 30, daysLeft: 1, unit },
      spend: { todayBurn: 10, dailyAvg: 10, unit },
    });
  });

  it('does not gain enough history for an average just by remaining offline', async () => {
    const { repos, save } = await setupBurnAccount();
    for (const [hoursAgo, value] of [
      [2, 12],
      [0, 10],
    ]) {
      await save(NOW.getTime() - hoursAgo * 3_600_000, [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ]);
    }
    expect((await loadView(repos, 'burn', NOW))?.burnStats).toEqual({
      credits: { todayBurn: 2, unit: 'USD' },
    });
    const later = new Date(NOW.getTime() + 30 * 86_400_000);
    expect((await loadView(repos, 'burn', later))?.burnStats).toEqual({});
  });

  it('does not substitute the wall clock for an invalid observation timestamp', async () => {
    const { repos } = await setupBurnAccount();
    jest.spyOn(repos.snapshots, 'latest').mockResolvedValue({
      providerId: 'poe',
      accountId: 'burn',
      fetchedAt: 'not-a-date',
      status: { type: 'ok' },
      meters: [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value: 10, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ],
    });
    const recent = jest.spyOn(repos.snapshots, 'recentMeterSamples');
    expect((await loadView(repos, 'burn', NOW))?.burnStats).toBeUndefined();
    expect((await loadViews(repos, NOW))[0].burnStats).toBeUndefined();
    expect(recent).not.toHaveBeenCalled();
  });
});

describe('newId', () => {
  it('is unique and keychain-safe', () => {
    const ids = new Set(Array.from({ length: 200 }, newId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});
