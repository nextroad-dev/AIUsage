import { meterKey } from '@/alerts/evaluate';
import {
  forecastBalanceBurn,
  forecastExhaustion,
  type BalanceBurnStats,
  type ExhaustionForecast,
} from '@/core/forecast';
import { manualSnapshot } from '@/core/manual';
import type { Meter, UsageSnapshot } from '@/core/types';
import type { Account, AlertRule, Health, Repos } from '@/db/repos';
import { getManualRenewals, getPausedAccounts, getPrices } from '@/data/prices';
import type { AccountView } from '@/data/summary';
import { providerById } from '@/providers/registry';
import { getRelayMetas } from '@/providers/relay/meta';

/** Everything the overview needs. Legacy manual/session accounts are historical and read-only. */
export async function loadViews(repos: Repos, now: Date): Promise<AccountView[]> {
  const accounts = await repos.accounts.list();
  if (accounts.length === 0) return [];
  const [context, health, favorites] = await Promise.all([
    loadContext(repos),
    repos.health.getMany(accounts.filter((account) => !isLegacy(account)).map((a) => a.id)),
    repos.settings.getJsonMany<boolean>(
      accounts.map((a) => `favorite:${a.id}`),
      false,
    ),
  ]);
  return Promise.all(
    accounts.map((account) =>
      loadAccountView(
        repos,
        account,
        now,
        context,
        health.get(account.id) ?? null,
        favorites.get(`favorite:${account.id}`)!,
      ),
    ),
  );
}

async function loadContext(repos: Repos, accountId?: string) {
  const [prices, manualRenewals, pausedSet, allRules, relayMetas] = await Promise.all([
    getPrices(repos),
    getManualRenewals(repos),
    getPausedAccounts(repos),
    repos.alerts.rules(accountId),
    getRelayMetas(repos),
  ]);
  return { prices, manualRenewals, pausedSet, allRules, relayMetas };
}

function isLegacy(account: Account): boolean {
  return (
    !!account.manual || account.authMethod === 'manual' || account.authMethod === 'webviewSession'
  );
}

async function loadAccountView(
  repos: Repos,
  account: Account,
  now: Date,
  context: Awaited<ReturnType<typeof loadContext>>,
  health: Health | null,
  favorite: boolean,
): Promise<AccountView> {
  const legacy = isLegacy(account);
  const snapshot = await loadAccountSnapshot(repos, account);
  return {
    account,
    meta: providerById(account.providerId),
    snapshot,
    health,
    source: legacy ? 'legacy' : 'auto',
    price: context.prices[account.id],
    favorite,
    forecasts: legacy || !snapshot ? undefined : await forecasts(repos, snapshot),
    burnStats: legacy || !snapshot ? undefined : await burnStats(repos, snapshot, now.getTime()),
    spendCaps: spendCapsFor(account.id, context.allRules),
    manualRenewsAt: context.manualRenewals[account.id],
    relayMeta: context.relayMetas[account.id],
    paused: context.pausedSet.has(account.id),
  };
}

/** Same frozen legacy fallback as loadSnapshot, using the account we already read. */
async function loadAccountSnapshot(repos: Repos, account: Account): Promise<UsageSnapshot | null> {
  const stored = await repos.snapshots.latest(account.id, account.providerId);
  if (stored || !account.manual) return stored;
  const state = await repos.manual.get(account.id);
  const recorded = Object.values(state)
    .map((v) => Date.parse(v.recordedAt))
    .filter(Number.isFinite);
  const anchors = account.manual.meters.map((m) => Date.parse(m.anchor)).filter(Number.isFinite);
  const lastRecorded = recorded.length
    ? Math.max(...recorded)
    : anchors.length
      ? Math.max(...anchors)
      : account.createdAt;
  return manualSnapshot(
    account.providerId,
    account.id,
    account.manual,
    state,
    new Date(lastRecorded),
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
  const observedAt = Date.parse(snapshot.fetchedAt);
  if (!Number.isFinite(observedAt)) return undefined;
  const samples = await repos.snapshots.recentMeterSamples(
    snapshot.accountId,
    snapshot.meters,
    7,
    observedAt,
  );
  const out: Record<string, BalanceBurnStats> = {};
  for (const m of burnMeters) {
    const key = meterKey(m);
    const stats = forecastBalanceBurn(m, samples[key] ?? [], observedAt, nowMs);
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
  const account = await repos.accounts.get(accountId);
  if (!account) return null;
  const [context, health, favorite] = await Promise.all([
    loadContext(repos, accountId),
    isLegacy(account) ? null : repos.health.get(accountId),
    repos.settings.getJson<boolean>(`favorite:${accountId}`, false),
  ]);
  return loadAccountView(repos, account, now, context, health, favorite);
}
