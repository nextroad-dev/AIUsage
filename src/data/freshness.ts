import type { Meter } from '@/core/types';
import type { AccountView } from '@/data/summary';

export const FRESHNESS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// The UI clock ticks every 30s; a just-finished fetch can be slightly ahead of that render's clock.
const CLOCK_SKEW_MS = 60_000;

export interface AccountFreshness {
  kind: 'fresh' | 'stale' | 'failed' | 'missing' | 'paused' | 'readonly';
  /** Time of an actual, usable snapshot, never a refresh attempt or a health timestamp. */
  observedAt?: number;
}

export interface FreshnessSummary {
  /** Automatic accounts expected to refresh; excludes paused and historical accounts. */
  total: number;
  current: number;
  needsAttention: number;
  /** Most recent usable observation among the accounts included in total. */
  lastSuccessAt?: number;
}

function hasReading(meter: Meter): boolean {
  const kind = meter.kind;
  switch (kind.type) {
    case 'percent':
      return Number.isFinite(kind.used);
    case 'amount':
      return (
        Number.isFinite(kind.used) && (kind.limit === undefined || Number.isFinite(kind.limit))
      );
    case 'balance':
      return Number.isFinite(kind.value);
  }
}

/** Pure freshness classification. It never changes a quota, even after its reset time. */
export function accountFreshness(view: AccountView, nowMs: number): AccountFreshness {
  const snapshot = view.snapshot;
  const at = Date.parse(snapshot?.fetchedAt ?? '');
  const observedAt =
    Number.isFinite(nowMs) &&
    Number.isFinite(at) &&
    at >= 0 &&
    at <= nowMs + CLOCK_SKEW_MS &&
    snapshot?.meters.some(hasReading)
      ? at
      : undefined;
  const observation = observedAt === undefined ? {} : { observedAt };

  if (view.paused) return { kind: 'paused', ...observation };
  if (
    view.source === 'legacy' ||
    view.account.manual ||
    view.account.authMethod === 'manual' ||
    view.account.authMethod === 'webviewSession'
  ) {
    return { kind: 'readonly', ...observation };
  }

  const statuses = [view.health?.statusType, snapshot?.status.type];
  if (
    statuses.some(
      (status) => status === 'authExpired' || status === 'error' || status === 'unsupported',
    )
  ) {
    return { kind: 'failed', ...observation };
  }
  if (observedAt === undefined) {
    // A first request can fail with a network/rate-limit "stale" status before any reading exists.
    return { kind: statuses.includes('stale') ? 'failed' : 'missing' };
  }
  if (statuses.includes('stale') || nowMs - observedAt > FRESHNESS_MAX_AGE_MS) {
    return { kind: 'stale', observedAt };
  }
  return { kind: 'fresh', observedAt };
}

export function freshnessSummary(views: readonly AccountView[], nowMs: number): FreshnessSummary {
  let total = 0;
  let current = 0;
  let lastSuccessAt: number | undefined;
  for (const view of views) {
    const freshness = accountFreshness(view, nowMs);
    if (freshness.kind === 'paused' || freshness.kind === 'readonly') continue;
    total++;
    if (freshness.kind === 'fresh') current++;
    if (
      freshness.observedAt !== undefined &&
      (lastSuccessAt === undefined || freshness.observedAt > lastSuccessAt)
    ) {
      lastSuccessAt = freshness.observedAt;
    }
  }
  return {
    total,
    current,
    needsAttention: total - current,
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
  };
}
