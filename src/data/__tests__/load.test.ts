import { loadView, loadViews } from '@/data/load';
import { newId } from '@/data/ids';
import { setAccountPaused, setManualRenewal, setPrice } from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { setRelayMeta } from '@/providers/relay/meta';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

describe('loadViews', () => {
  async function setup() {
    const db = memoryDriver();
    await migrate(db);
    return createRepos(db);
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
    await setPrice(repos, 'a', { amount: 120, currency: 'USD', cycle: 'yearly' });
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
    expect(a.burnStats?.credits).toMatchObject({ dailyAvg: 10, daysLeft: 4, unit: 'USD' });
    expect(a.burnStats?.spend).toMatchObject({ dailyAvg: 7.5, unit: 'USD' });
    expect(a.burnStats?.spend?.daysLeft).toBeUndefined();
    expect(m.source).toBe('legacy');
    expect(m.burnStats).toBeUndefined();
  });
});

describe('newId', () => {
  it('is unique and keychain-safe', () => {
    const ids = new Set(Array.from({ length: 200 }, newId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});
