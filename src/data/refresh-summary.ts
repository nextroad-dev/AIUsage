import type { AccountView } from '@/data/summary';
import type { CycleResult } from '@/refresh/coordinator';
import type { RefreshOutcome } from '@/refresh/refresh-account';

export interface RefreshFailure {
  /** Optional only for older callers constructing a summary directly. */
  accountId?: string;
  /** Provider name plus the user's alias; relay sites already use their own name. */
  name: string;
  message: string;
  kind?: string;
  retryAfterAt?: number;
  skipped?: boolean;
}

/** What a manual refresh achieved, for the notice shown after the refresh button. */
export type RefreshSummary =
  | { kind: 'ok'; updated: number }
  | { kind: 'partial'; updated: number; failed: RefreshFailure[] }
  | { kind: 'idle' }
  | { kind: 'timeout' };

export function accountName(v: AccountView): string {
  const provider =
    v.meta?.id === 'relay' ? v.account.label : (v.meta?.name ?? v.account.providerId);
  const alias = v.account.label.trim();
  return alias && alias !== provider ? `${provider} · ${alias}` : provider;
}

/** Never render arbitrary provider/storage error text, even in older hand-built summaries. */
export function safeRefreshMessage(kind?: string, message?: string): string {
  switch (kind) {
    case 'invalid-credential':
      return 'The credential was rejected. Re-enter or re-authorize this account.';
    case 'rate-limited':
      return message === 'Refresh was skipped. Please wait before retrying.'
        ? message
        : 'The service is rate limiting requests. Will retry later.';
    case 'network':
      return message === 'The request timed out.' ? message : 'Could not reach the service.';
    case 'server':
      return 'The service returned an error. Please try again later.';
    case 'unsupported':
      return 'The response was not recognized. The service may have changed.';
    case 'no-plugin':
      return 'Automatic collection is not available for this provider.';
    case 'missing-account':
      return 'This account no longer exists.';
    default:
      return 'Refresh could not finish. Please try again.';
  }
}

/**
 * Successes and failures of one refresh. Accounts skipped as legacy, read-only or paused are
 * neither: they were never meant to refresh. A failure keeps the account's name and the short,
 * translatable reason the refresh recorded.
 */
export function summarizeOutcomes(
  outcomes: Record<string, RefreshOutcome>,
  views: AccountView[],
): RefreshSummary {
  const byId = new Map(views.map((v) => [v.account.id, v]));
  let updated = 0;
  const failed: RefreshFailure[] = [];
  for (const [id, o] of Object.entries(outcomes)) {
    if (o.type === 'ok') updated++;
    else if (
      o.type === 'failed' ||
      (o.type === 'skipped' && (o.reason === 'rate-limited' || o.reason === 'missing-account'))
    ) {
      const v = byId.get(id);
      const kind =
        o.type === 'failed'
          ? o.kind
          : o.reason === 'missing-account'
            ? 'missing-account'
            : v?.health?.statusType === 'authExpired'
              ? 'invalid-credential'
              : 'rate-limited';
      const retryAfterAt =
        'retryAfterAt' in o && typeof o.retryAfterAt === 'number'
          ? o.retryAfterAt
          : v?.health?.retryAfterAt;
      failed.push({
        accountId: id,
        name: v ? accountName(v) : id,
        kind,
        message:
          o.type === 'failed'
            ? o.message
            : kind === 'rate-limited' &&
                v?.health?.errorKind !== 'rate-limited' &&
                retryAfterAt === undefined
              ? 'Refresh was skipped. Please wait before retrying.'
              : safeRefreshMessage(kind),
        ...(retryAfterAt !== undefined && Number.isFinite(retryAfterAt) ? { retryAfterAt } : {}),
        ...(o.type === 'skipped' ? { skipped: true } : {}),
      });
    }
  }
  return failed.length
    ? { kind: 'partial', updated, failed }
    : updated > 0
      ? { kind: 'ok', updated }
      : { kind: 'idle' };
}

export function summarizeCycle(result: CycleResult, views: AccountView[]): RefreshSummary {
  if (result.timedOut) return { kind: 'timeout' };
  return summarizeOutcomes(result.outcomes, views);
}
