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

export type ExhaustionForecast = { kind: 'possible' } | { kind: 'estimated'; at: number };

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
  const first = cyclePoints.filter((point) => point.at < observedAt).sort((a, b) => a.at - b.at)[0];
  if (first && observedAt - first.at >= 15 * MINUTE) {
    const change = used - first.used;
    if (change <= 0.02) return undefined;
    const at = observedAt + ((1 - used) * (observedAt - first.at)) / change;
    return at < resetAt ? { kind: 'estimated', at } : undefined;
  }

  const length = WINDOW_MS[meter.id];
  if (!length) return undefined;
  const elapsed = observedAt - (resetAt - length);
  if (elapsed >= 15 * MINUTE && used > 0.02 && used > elapsed / length) {
    return { kind: 'possible' };
  }
  return undefined;
}
