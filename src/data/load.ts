import { meterKey } from '@/alerts/evaluate';
import {
  forecastBalanceBurn,
  forecastExhaustion,
  type BalanceBurnStats,
  type ExhaustionForecast,
} from '@/core/forecast';
import type { Meter, UsageSnapshot } from '@/core/types';
import type { AlertRule, Repos } from '@/db/repos';
import { getManualRenewals, getPausedAccounts, getPrices } from '@/data/prices';
import type { AccountView } from '@/data/summary';
import { providerById } from '@/providers/registry';
import { getRelayMetas } from '@/providers/relay/meta';
import { loadSnapshot } from '@/refresh/refresh-account';

/** Everything the overview needs. Legacy manual/session accounts are historical and read-only. */
export async function loadViews(repos: Repos, now: Date): Promise<AccountView[]> {
  const accounts = await repos.accounts.list();
  const [prices, manualRenewals, pausedSet, allRules, relayMetas] = await Promise.all([
    getPrices(repos),
    getManualRenewals(repos),
    getPausedAccounts(repos),
    repos.alerts.rules(),
    getRelayMetas(repos),
  ]);
  const nowMs = now.getTime();
  return Promise.all(
    accounts.map(async (account) => {
      const legacy =
        !!account.manual ||
        account.authMethod === 'manual' ||
        account.authMethod === 'webviewSession';
      const snapshot = await loadSnapshot(repos, account.id, now);
      return {
        account,
        meta: providerById(account.providerId),
        snapshot,
        health: legacy ? null : await repos.health.get(account.id),
        source: legacy ? ('legacy' as const) : ('auto' as const),
        price: prices[account.id],
        favorite: await repos.settings.getJson<boolean>(`favorite:${account.id}`, false),
        forecasts: legacy || !snapshot ? undefined : await forecasts(repos, snapshot),
        burnStats:
          legacy || !snapshot ? undefined : await burnStats(repos, snapshot, nowMs),
        spendCaps: spendCapsFor(account.id, allRules),
        manualRenewsAt: manualRenewals[account.id],
        relayMeta: relayMetas[account.id],
        paused: pausedSet.has(account.id),
      };
    }),
  );
}

async function forecasts(
  repos: Repos,
  snapshot: UsageSnapshot,
): Promise<Record<string, ExhaustionForecast>> {
  const samples = await repos.snapshots.cycleSamples(snapshot.accountId, snapshot.meters);
  const out: Record<string, ExhaustionForecast> = {};
  const observedAt = Date.parse(snapshot.fetchedAt);
  for (const m of snapshot.meters) {
    const key = meterKey(m);
    const forecast = forecastExhaustion(m, samples[key] ?? [], observedAt);
    if (forecast) out[key] = forecast;
  }
  return out;
}

function spendCapsFor(accountId: string, rules: AlertRule[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rules) {
    if (r.accountId !== accountId || r.kind !== 'spend-over' || !r.enabled) continue;
    out[`${r.meterId}${r.model ? `:${r.model}` : ''}`] = r.threshold;
  }
  return out;
}

async function burnStats(
  repos: Repos,
  snapshot: UsageSnapshot,
  nowMs: number,
): Promise<Record<string, BalanceBurnStats> | undefined> {
  const burnMeters = snapshot.meters.filter(isBurnMeter);
  if (burnMeters.length === 0) return undefined;
  const samples = await repos.snapshots.recentMeterSamples(
    snapshot.accountId,
    snapshot.meters,
    7,
    nowMs,
  );
  const out: Record<string, BalanceBurnStats> = {};
  for (const m of burnMeters) {
    const key = meterKey(m);
    const stats = forecastBalanceBurn(m, samples[key] ?? [], nowMs);
    if (stats) out[key] = stats;
  }
  return out;
}

function isBurnMeter(m: Meter): boolean {
  return m.kind.type === 'balance' || (m.kind.type === 'amount' && m.kind.limit === undefined);
}

export async function loadView(
  repos: Repos,
  accountId: string,
  now: Date,
): Promise<AccountView | null> {
  return (await loadViews(repos, now)).find((v) => v.account.id === accountId) ?? null;
}
