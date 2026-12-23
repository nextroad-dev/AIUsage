import { usedFraction } from './meter-utils';
import type { Meter } from './types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Window lengths for the meter ids providers use; unknown ids rely on recorded samples only. */
const WINDOW_MS: Record<string, number> = {
  session: 5 * HOUR,
  five_hour: 5 * HOUR,
  daily: DAY,
  weekly: 7 * DAY,
  monthly: 30 * DAY,
};

export interface UsagePoint {
  /** epoch ms the value was observed */
  at: number;
  /** used fraction 0..1+ */
  used: number;
}

export type ExhaustionForecast = { kind: 'possible' } | { kind: 'measured'; at: number };

function recentWindowMs(meterId: string): number {
  const len = WINDOW_MS[meterId];
  return len !== undefined && len <= 5 * HOUR ? 2 * HOUR : DAY;
}

/**
 * When will this window run out at the current pace? Linear projection from the earliest measured
 * point of the current cycle (or the window start, where usage is zero, when the window length is
 * known) to the latest value. A faster recent pace (samples within the recent window) also counts,
 * so burst usage near the end of a long window warns promptly. With too little measured history a
 * known window length still gives a cycle-average pace hint. Returns a forecast only when it lands
 * before the reset — a window that lasts until it resets needs no warning.
 */
export function forecastExhaustion(
  meter: Meter,
  cyclePoints: UsagePoint[],
  observedAt: number,
): ExhaustionForecast | undefined {
  const used = usedFraction(meter);
  if (used === undefined || used >= 1) return undefined;
  const resetAt = Date.parse(meter.resetsAt ?? '');
  if (!Number.isFinite(resetAt) || resetAt <= observedAt) return undefined;

  // cycleSamples includes the current reading. Only an earlier observation can establish a rate.
  const earlier = cyclePoints
    .filter((point) => point.at < observedAt)
    .sort((a, b) => a.at - b.at);
  const first = earlier[0];
  if (first && observedAt - first.at >= 15 * MINUTE) {
    const change = used - first.used;
    if (change <= 0.02) return undefined;

    const history = [...cyclePoints]
      .filter((point) => point.at <= observedAt)
      .sort((a, b) => a.at - b.at);
    const points = [...history];
    const len = WINDOW_MS[meter.id];
    if (len !== undefined) {
      const start = resetAt - len;
      if (start < observedAt) points.unshift({ at: start, used: 0 });
    }
    points.push({ at: observedAt, used });
    const rates: number[] = [];

    const cycleFirst = points[0];
    const span = observedAt - cycleFirst.at;
    if (span >= 15 * MINUTE && used - cycleFirst.used > 0.02) {
      rates.push((used - cycleFirst.used) / span);
    }

    const horizon = recentWindowMs(meter.id);
    const recent = history.filter((point) => point.at >= observedAt - horizon);
    if (recent.length > 0) {
      const recentFirst = recent[0];
      const recentSpan = observedAt - recentFirst.at;
      if (recentSpan >= 15 * MINUTE && used - recentFirst.used > 0.02) {
        rates.push((used - recentFirst.used) / recentSpan);
      }
    }

    if (rates.length === 0) return undefined;
    const rate = Math.max(...rates);
    const at = observedAt + (1 - used) / rate;
    return at < resetAt ? { kind: 'measured', at } : undefined;
  }

  // Not enough measured history (e.g. only the current reading): fall back to the cycle-average hint.
  const length = WINDOW_MS[meter.id];
  if (!length) return undefined;
  const elapsed = observedAt - (resetAt - length);
  if (elapsed >= 15 * MINUTE && used > 0.02 && used > elapsed / length) {
    return { kind: 'possible' };
  }
  return undefined;
}

export interface BalanceBurnStats {
  todayBurn?: number;
  dailyAvg?: number;
  daysLeft?: number;
  unit: string;
}

const SIX_HOURS = 6 * HOUR;
const MAX_DAYS_LEFT = 365;

function localDayKey(ms: number): string | undefined {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return undefined;
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * Burn-down stats for balances (where decreases are spend and top-ups are ignored) and unlimited
 * spend meters (where increases are spend and resets are ignored). A short observed span does not
 * produce a daily average or days left; the span is also floored at one day so a partial day does
 * not extrapolate wildly. The current value and averaging span are anchored at its real observation
 * time; `now` only suppresses todayBurn when that observation is no longer from today. Returns
 * undefined when there is no meaningful burn.
 */
export function forecastBalanceBurn(
  meter: Meter,
  samples: { at: number; value: number }[],
  observedAt: number,
  now = observedAt,
): BalanceBurnStats | undefined {
  const kind = meter.kind;
  if (kind.type === 'percent') return undefined;
  if (kind.type === 'amount' && kind.limit !== undefined) return undefined;
  const isBalance = kind.type === 'balance';
  const currentValue = kind.type === 'balance' ? kind.value : kind.used;
  const unit = kind.unit;
  const observedDay = localDayKey(observedAt);
  if (observedDay === undefined || !Number.isFinite(currentValue)) return undefined;

  const points = [
    ...samples.filter(
      (s) =>
        Number.isFinite(s.value) && Number.isFinite(new Date(s.at).getTime()) && s.at < observedAt,
    ),
    { at: observedAt, value: currentValue },
  ].sort((a, b) => a.at - b.at);
  const observedToday = localDayKey(now) === observedDay;
  let todayBurn = 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const delta = isBalance ? prev.value - curr.value : curr.value - prev.value;
    if (delta <= 0) continue;
    total += delta;
    if (observedToday && localDayKey(curr.at) === observedDay) todayBurn += delta;
  }

  const span = points.length > 1 ? points[points.length - 1].at - points[0].at : 0;
  let dailyAvg: number | undefined;
  let daysLeft: number | undefined;
  if (total > 0 && span >= SIX_HOURS) {
    const spanDays = Math.max(span / DAY, 1);
    dailyAvg = total / spanDays;
    if (kind.type === 'balance' && kind.value > 0 && dailyAvg > 0) {
      const days = kind.value / dailyAvg;
      if (days < MAX_DAYS_LEFT) daysLeft = days;
    }
  }

  if (todayBurn <= 0 && !(dailyAvg !== undefined && dailyAvg > 0)) return undefined;
  return {
    ...(todayBurn > 0 ? { todayBurn } : {}),
    ...(dailyAvg !== undefined ? { dailyAvg } : {}),
    ...(daysLeft !== undefined ? { daysLeft } : {}),
    unit,
  };
}
