import { meterKey } from '@/alerts/evaluate';
import { forecastBalanceBurn, forecastExhaustion } from '@/core/forecast';
import { loadView, loadViews } from '@/data/load';
import { getManualRenewals, getPausedAccounts, getPrices } from '@/data/prices';
import type { AccountView } from '@/data/summary';
import { migrate } from '@/db/migrations';
import { createRepos, type Repos } from '@/db/repos';
import { providerById } from '@/providers/registry';
import { getRelayMetas } from '@/providers/relay/meta';
import { loadSnapshot } from '@/refresh/refresh-account';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

/** Pre-optimization loadViews data flow, retained only as a same-fixture SQL-count baseline. */
async function loadViewsBeforeOptimization(repos: Repos): Promise<AccountView[]> {
  const accounts = await repos.accounts.list();
  const [prices, manualRenewals, paused, rules, relayMetas] = await Promise.all([
    getPrices(repos),
    getManualRenewals(repos),
    getPausedAccounts(repos),
    repos.alerts.rules(),
    getRelayMetas(repos),
  ]);
  return Promise.all(
    accounts.map(async (account) => {
      const legacy =
        !!account.manual ||
        account.authMethod === 'manual' ||
        account.authMethod === 'webviewSession';
      const snapshot = await loadSnapshot(repos, account.id, NOW);
      const health = legacy ? null : await repos.health.get(account.id);
      const favorite = await repos.settings.getJson<boolean>(`favorite:${account.id}`, false);
      const forecasts: NonNullable<AccountView['forecasts']> = {};
      let burnStats: AccountView['burnStats'];
      if (!legacy && snapshot) {
        const samples = await repos.snapshots.cycleSamples(account.id, snapshot.meters);
        for (const meter of snapshot.meters) {
          const key = meterKey(meter);
          const forecast = forecastExhaustion(
            meter,
            samples[key] ?? [],
            Date.parse(snapshot.fetchedAt),
          );
          if (forecast) forecasts[key] = forecast;
        }
        const targets = snapshot.meters.filter(
          (m) =>
            m.kind.type === 'balance' || (m.kind.type === 'amount' && m.kind.limit === undefined),
        );
        if (targets.length) {
          const recent = await repos.snapshots.recentMeterSamples(
            account.id,
            snapshot.meters,
            7,
            NOW.getTime(),
          );
          burnStats = {};
          for (const meter of targets) {
            const key = meterKey(meter);
            const stats = forecastBalanceBurn(meter, recent[key] ?? [], NOW.getTime());
            if (stats) burnStats[key] = stats;
          }
        }
      }
      const spendCaps: Record<string, number> = {};
      for (const rule of rules) {
        if (rule.accountId === account.id && rule.kind === 'spend-over' && rule.enabled) {
          spendCaps[`${rule.meterId}${rule.model ? `:${rule.model}` : ''}`] = rule.threshold;
        }
      }
      return {
        account,
        meta: providerById(account.providerId),
        snapshot,
        health,
        source: legacy ? ('legacy' as const) : ('auto' as const),
        price: prices[account.id],
        favorite,
        forecasts: legacy || !snapshot ? undefined : forecasts,
        burnStats,
        spendCaps,
        manualRenewsAt: manualRenewals[account.id],
        relayMeta: relayMetas[account.id],
        paused: paused.has(account.id),
      };
    }),
  );
}

describe('load SQL query counts', () => {
  it.each([1, 10])(
    'preserves full views while reducing reads for %i automatic accounts',
    async (count) => {
      const db = memoryDriver();
      await migrate(db);
      const repos = createRepos(db);
      for (let i = 0; i < count; i++) {
        const id = `account-${i}`;
        await repos.accounts.create({
          id,
          providerId: 'poe',
          label: id,
          authMethod: 'apiKey',
          createdAt: i,
        });
        await repos.health.recordSuccess(id, NOW.getTime());
        await repos.settings.setJson(`favorite:${id}`, i % 2 === 0);
        for (const daysAgo of [2, 1, 0]) {
          await repos.snapshots.save({
            providerId: 'poe',
            accountId: id,
            fetchedAt: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(),
            status: { type: 'ok' },
            plan: 'Pro',
            renewsAt: '2026-11-01T00:00:00.000Z',
            meters: [
              {
                id: 'weekly',
                label: 'Weekly',
                scope: { type: 'overall' },
                kind: { type: 'percent', used: 70 - daysAgo * 15 },
                resetsAt: new Date(NOW.getTime() + 3 * 86_400_000).toISOString(),
              },
              {
                id: 'credits',
                label: 'Credits',
                scope: { type: 'overall' },
                kind: {
                  type: 'balance',
                  value: 40 + daysAgo * 10,
                  unit: 'USD',
                },
              },
            ],
          });
        }
      }
      const first = jest.spyOn(db, 'first');
      const all = jest.spyOn(db, 'all');
      const reads = () => first.mock.calls.length + all.mock.calls.length;
      const reset = () => {
        first.mockClear();
        all.mockClear();
      };

      const before = await loadViewsBeforeOptimization(repos);
      const beforeReads = reads();
      expect(beforeReads).toBe(6 + 7 * count);
      reset();
      const after = await loadViews(repos, NOW);
      const afterReads = reads();
      expect(after).toEqual(before);
      expect(afterReads).toBe(8 + 4 * count);
      expect(first.mock.calls.filter(([sql]) => sql.includes('FROM accounts'))).toHaveLength(0);
      expect(all.mock.calls.filter(([sql]) => sql.includes('FROM account_health'))).toHaveLength(1);
      expect(all.mock.calls.filter(([sql]) => sql.includes('FROM settings'))).toHaveLength(1);
      reset();
      const single = await loadView(repos, 'account-0', NOW);
      const singleReads = reads();
      expect(single).toEqual(before[0]);
      expect(singleReads).toBe(12);
      expect(single?.burnStats?.credits).toMatchObject({
        dailyAvg: 10,
        daysLeft: 4,
      });
      expect(single?.forecasts?.weekly).toBeDefined();
      console.info(
        `SQL reads (${count} accounts): overview ${beforeReads} -> ${afterReads}; single ${beforeReads} -> ${singleReads}`,
      );
    },
  );
});
