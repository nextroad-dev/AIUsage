import { z } from 'zod';

/** Only the reset odds, source time and latest confirmed global reset are read. */
const time = z.iso.datetime({ offset: true }).nullable().catch(null);
const fraction = z.number().finite().min(0).max(1).nullable().catch(null);
const hours = z.number().finite().positive().nullable().catch(null);

export const forecastSchema = z.object({
  generatedAt: time,
  lastResetAt: time,
  nearTerm: z
    .object({
      hours,
      probability: fraction,
    })
    .nullable()
    .catch(null),
  next24Hours: z
    .object({
      probability: fraction,
    })
    .nullable()
    .catch(null),
});

export const RECENT_RESET_WINDOW_MS = 24 * 60 * 60_000;

/** Converts a source probability fraction (0..1) to a rounded integer percentage (0..100). */
export function toPercent(probability: number | null | undefined): number | null {
  if (probability == null || !Number.isFinite(probability) || probability < 0 || probability > 1) {
    return null;
  }
  return Math.round(probability * 100);
}

/** The latest confirmed global reset while it is still within the 24-hour banner window. */
export function recentGlobalReset(
  forecast: Forecast | null | undefined,
  nowMs: number,
): { at: number; iso: string } | undefined {
  const iso = forecast?.lastResetAt;
  if (!iso) return undefined;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  if (at > nowMs + 60_000) return undefined;
  if (nowMs - at > RECENT_RESET_WINDOW_MS) return undefined;
  return { at, iso };
}

export const schemas = {
  forecast: forecastSchema,
};
export type Endpoint = keyof typeof schemas;
export type Forecast = z.infer<typeof forecastSchema>;
export type Payloads = {
  forecast: Forecast;
};
