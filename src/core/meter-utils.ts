import type { Meter } from './types';

export type UsageLevel = 'good' | 'warn' | 'bad' | 'unknown';

export const WARN_AT = 0.6;
export const BAD_AT = 0.85;

/** Used fraction 0..1+ (undefined for balances or amounts without a limit). */
export function usedFraction(m: Meter): number | undefined {
  switch (m.kind.type) {
    case 'percent':
      return m.kind.used / 100;
    case 'amount':
      return m.kind.limit && m.kind.limit > 0 ? m.kind.used / m.kind.limit : undefined;
    case 'balance':
      return undefined;
  }
}

export function level(fraction: number | undefined): UsageLevel {
  if (fraction === undefined || Number.isNaN(fraction)) return 'unknown';
  if (fraction >= BAD_AT) return 'bad';
  if (fraction >= WARN_AT) return 'warn';
  return 'good';
}

export function remaining(m: Meter): number | undefined {
  switch (m.kind.type) {
    case 'percent':
      return Math.max(0, 100 - m.kind.used);
    case 'amount':
      return m.kind.limit === undefined ? undefined : Math.max(0, m.kind.limit - m.kind.used);
    case 'balance':
      return m.kind.value;
  }
}

export interface Countdown {
  ms: number;
  /** "2d 3h" | "3h 12m" | "12m" | "<1m" */
  label: string;
  elapsed: boolean;
}

export function countdown(resetsAt: string | undefined, now: Date): Countdown | undefined {
  if (!resetsAt) return undefined;
  const t = Date.parse(resetsAt);
  if (Number.isNaN(t)) return undefined;
  const ms = t - now.getTime();
  if (ms <= 0) return { ms: 0, label: '0m', elapsed: true };
  const mins = Math.floor(ms / 60_000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  let label: string;
  if (days > 0) label = `${days}d ${hours}h`;
  else if (hours > 0) label = `${hours}h ${m}m`;
  else if (mins > 0) label = `${m}m`;
  else label = '<1m';
  return { ms, label, elapsed: false };
}

/** True for an add-on quota with nothing in it: a zero balance, or zero spend with no limit. */
export function isEmptyExtra(m: Meter): boolean {
  const k = m.kind;
  if (k.type === 'balance') return k.value === 0;
  if (k.type === 'amount') return k.used === 0 && !k.limit;
  return false;
}

/**
 * Meters worth showing: empty add-on quotas (e.g. a credits balance of 0 next to the plan
 * windows) are dropped. A meter that is the account's only one always stays, since then the zero
 * is the information.
 */
export function visibleMeters(meters: Meter[]): Meter[] {
  if (meters.length <= 1) return meters;
  const shown = meters.filter((m) => !isEmptyExtra(m));
  return shown.length > 0 ? shown : meters;
}

/** The meter to highlight on a card: highest used fraction; meters without a ratio rank last. */
export function mostConstrained(meters: Meter[]): Meter | undefined {
  let best: Meter | undefined;
  let bestF = -1;
  for (const m of meters) {
    const f = usedFraction(m) ?? -0.5;
    if (f > bestF) {
      best = m;
      bestF = f;
    }
  }
  return best;
}

/**
 * Alert cycle identity retains the reset timestamp, including historic key formats. Compare
 * persisted identities with sameCycleKey: provider countdown estimates can drift between reads.
 */
export function cycleKey(accountId: string, m: Meter): string {
  const scope = m.scope.type === 'model' ? `:${m.scope.name}` : '';
  return `${accountId}:${m.id}${scope}:${m.resetsAt ?? 'none'}`;
}

/** Five minutes of provider clock/countdown drift must not re-send a fired cycle. */
export const RESET_DRIFT_MS = 5 * 60_000;

/**
 * Compare actual reset instants instead of rounding into buckets: even a one-second drift can
 * straddle a bucket boundary. Prefix/suffix keep accounts, models and spend caps independent.
 * Matching the stored firing's timestamp also prevents repeated small shifts accumulating into
 * an unbounded extension of a cycle. Old ISO-based keys need no data migration.
 */
export function sameCycleKey(a: string, b: string): boolean {
  if (a === b) return true;
  const pattern =
    /^(.*:)(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))(:.*)?$/;
  const left = pattern.exec(a);
  const right = pattern.exec(b);
  if (!left || !right || left[1] !== right[1] || left[3] !== right[3]) return false;
  const delta = Math.abs(Date.parse(left[2]) - Date.parse(right[2]));
  return Number.isFinite(delta) && delta <= RESET_DRIFT_MS;
}

const HOUR = 3_600_000;
/** Window length by the meter ids providers share; calendar-month windows are handled apart. */
const FIXED_WINDOWS: Record<string, number> = {
  session: 5 * HOUR,
  weekly: 7 * 24 * HOUR,
  usage_weekly: 7 * 24 * HOUR,
  today: 24 * HOUR,
  usage_daily: 24 * HOUR,
};
const MONTHLY = new Set(['monthly', 'month', 'usage_monthly', 'premium', 'chat', 'completions']);

/**
 * How far through its window a meter is, 0..1: where an even pace would have the bar now.
 * Undefined when the window length is not known for this meter id or the reset is missing/past.
 */
export function elapsedFraction(m: Meter, now: Date): number | undefined {
  const end = m.resetsAt ? Date.parse(m.resetsAt) : NaN;
  if (!Number.isFinite(end) || end <= now.getTime()) return undefined;
  let start: number;
  const fixed = FIXED_WINDOWS[m.id];
  if (fixed) start = end - fixed;
  else if (MONTHLY.has(m.id)) {
    const d = new Date(end);
    d.setMonth(d.getMonth() - 1);
    start = d.getTime();
  } else return undefined;
  const f = (now.getTime() - start) / (end - start);
  return f >= 0 && f <= 1 ? f : undefined;
}
