import {
  daysUntil,
  formatAmount,
  formatCountdown,
  formatDate,
  formatNumber,
} from "@/core/format";
import { countdown, cycleKey, usedFraction } from "@/core/meter-utils";
import type { Meter } from "@/core/types";
import {
  deriveStatus,
  effectiveRenewalAt,
  type AccountView,
} from "@/data/summary";
import type { AlertKind, AlertRule } from "@/db/repos";
import { t } from "@/i18n";

export interface AlertSettings {
  enabled: boolean;
  /** used-fraction thresholds, ascending, e.g. [0.8, 0.95] */
  thresholds: number[];
  authExpired: boolean;
  /** remind at the expected reset time of a window that was used up (100%); refresh to confirm */
  windowReset: boolean;
  /** notify when a Codex weekly window restarts well before its scheduled reset */
  earlyReset: boolean;
  /** warn when the current pace empties a window before it resets */
  paceExhaust: boolean;
  /** remind before a paid plan renews or ends */
  renewal: { enabled: boolean; days: number };
  backgroundRefresh: boolean;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: true,
  thresholds: [0.8, 0.95],
  authExpired: true,
  windowReset: true,
  earlyReset: true,
  paceExhaust: false,
  renewal: { enabled: true, days: 3 },
  backgroundRefresh: true,
};

export function mergeAlertSettings(
  stored: Partial<AlertSettings> | null | undefined,
): AlertSettings {
  const s = stored ?? {};
  const thresholds = Array.isArray(s.thresholds)
    ? [
        ...new Set(
          s.thresholds.filter(
            (x) => typeof x === "number" && x > 0 && x <= 1.5,
          ),
        ),
      ].sort((a, b) => a - b)
    : DEFAULT_ALERT_SETTINGS.thresholds;
  return {
    enabled: s.enabled ?? DEFAULT_ALERT_SETTINGS.enabled,
    thresholds,
    authExpired: s.authExpired ?? DEFAULT_ALERT_SETTINGS.authExpired,
    windowReset: s.windowReset ?? DEFAULT_ALERT_SETTINGS.windowReset,
    earlyReset: s.earlyReset ?? DEFAULT_ALERT_SETTINGS.earlyReset,
    paceExhaust: s.paceExhaust ?? DEFAULT_ALERT_SETTINGS.paceExhaust,
    renewal: { ...DEFAULT_ALERT_SETTINGS.renewal, ...s.renewal },
    backgroundRefresh:
      s.backgroundRefresh ?? DEFAULT_ALERT_SETTINGS.backgroundRefresh,
  };
}

export interface AlertEvent {
  /** stable id of the rule instance, used with cycleKey for once-per-cycle de-duplication */
  ruleId: string;
  cycleKey: string;
  kind: AlertKind;
  accountId: string;
  title: string;
  body: string;
  /** thresholds already below this event's threshold in the same cycle; recorded silently */
  alsoMarkFired?: { ruleId: string; cycleKey: string }[];
  /**
   * Deliver at this epoch ms instead of now. Scheduled events are idempotent: re-sending one
   * replaces the pending notification with the same `ruleId`, so they skip de-duplication.
   */
  at?: number;
}

export const meterKey = (m: Meter): string =>
  `${m.id}${m.scope.type === "model" ? `:${m.scope.name}` : ""}`;

function ruleFor(
  rules: AlertRule[],
  accountId: string,
  m: Meter,
  kind: AlertRule["kind"],
): AlertRule | undefined {
  const model = m.scope.type === "model" ? m.scope.name : undefined;
  return rules.find(
    (r) =>
      r.accountId === accountId &&
      r.kind === kind &&
      r.meterId === m.id &&
      r.model === model,
  );
}

/** per-meter override: matches by account + meter id + model */
export function overrideFor(
  rules: AlertRule[],
  accountId: string,
  m: Meter,
): AlertRule | undefined {
  return ruleFor(rules, accountId, m, "usage-over");
}

/** per-meter low balance threshold rule */
export function balanceLowRuleFor(
  rules: AlertRule[],
  accountId: string,
  m: Meter,
): AlertRule | undefined {
  return ruleFor(rules, accountId, m, "balance-low");
}

/** per-meter spend budget rule for unlimited amount meters */
export function spendCapRuleFor(
  rules: AlertRule[],
  accountId: string,
  m: Meter,
): AlertRule | undefined {
  return ruleFor(rules, accountId, m, "spend-over");
}

/** Renders an unlimited spend meter as a limited one when the user set a budget for it. */
export function applySpendCap(m: Meter, cap?: number): Meter {
  if (
    m.kind.type === "amount" &&
    m.kind.limit === undefined &&
    cap &&
    cap > 0
  ) {
    return { ...m, kind: { ...m.kind, limit: cap } };
  }
  return m;
}

export type OverrideChoice = "default" | "off" | number;

/** Current per-meter override as a UI choice. */
export function choiceFor(
  rules: AlertRule[],
  accountId: string,
  m: Meter,
): OverrideChoice {
  const r = overrideFor(rules, accountId, m);
  if (!r) return "default";
  return r.enabled ? r.threshold : "off";
}

/** A window counts as used up once it reads as 100% (providers round, e.g. 99.6%). */
export const USED_UP = 0.995;

/** Usage must drop this far below a threshold before a no-reset alert can fire again. */
export const REARM_HYSTERESIS = 0.02;

const pctText = (f: number) => `${formatNumber(Math.round(f * 100), 0)}%`;

function displayName(v: AccountView): string {
  const base = v.meta?.name ?? v.account.providerId;
  return v.account.label && v.account.label !== base
    ? t("{label} ({detail})", { label: base, detail: v.account.label })
    : base;
}

function meterName(m: Meter): string {
  return m.scope.type === "model"
    ? t("{label} ({detail})", { label: t(m.label), detail: m.scope.name })
    : t(m.label);
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Pure rule evaluation: which alerts are due for these accounts right now? De-duplication
 * (once per reset cycle) is applied by the dispatcher using ruleId + cycleKey.
 */
export function evaluateAlerts(input: {
  views: AccountView[];
  settings: AlertSettings;
  overrides: AlertRule[];
  now: Date;
}): AlertEvent[] {
  const { views, settings, overrides, now } = input;
  if (!settings.enabled) return [];
  const events: AlertEvent[] = [];

  for (const v of views) {
    if (v.source === "legacy") continue;
    if (v.paused) continue;
    const name = displayName(v);

    if (settings.authExpired && deriveStatus(v).kind === "authExpired") {
      events.push({
        ruleId: `${v.account.id}|auth-expired`,
        cycleKey: `${v.account.id}:auth:${v.health?.lastSuccessAt ?? 0}`,
        kind: "auth-expired",
        accountId: v.account.id,
        // short title (it is truncated on the lock screen); the account goes in the body
        title: t("Sign in again"),
        body: t("{name}: the login was rejected, usage cannot update.", {
          name,
        }),
      });
    }

    // --- paid plan renews or ends soon ---
    const renewsAt = effectiveRenewalAt(v);
    if (
      settings.renewal.enabled &&
      renewsAt !== undefined &&
      renewsAt > now.getTime()
    ) {
      const days = daysUntil(renewsAt, now.getTime());
      if (days <= settings.renewal.days) {
        events.push({
          ruleId: `${v.account.id}|renewal-soon`,
          cycleKey: `${v.account.id}:renew:${renewsAt}`,
          kind: "renewal-soon",
          accountId: v.account.id,
          title: t("Plan ends {date}", { date: formatDate(renewsAt) }),
          body:
            days <= 1
              ? t("{name}: ends or renews within a day.", { name })
              : t("{name}: ends or renews in {n} days.", { name, n: days }),
        });
      }
    }

    for (const m of v.snapshot?.meters ?? []) {
      const key = meterKey(m);

      // --- balance low: once per local day while below the user's threshold ---
      if (m.kind.type === "balance") {
        const rule = balanceLowRuleFor(overrides, v.account.id, m);
        if (rule?.enabled && m.kind.value <= rule.threshold) {
          events.push({
            ruleId: `${v.account.id}|${key}|balance-low`,
            cycleKey: `${v.account.id}:${key}:low:${localDateKey(now)}`,
            kind: "balance-low",
            accountId: v.account.id,
            title: t("{meter} is low", { meter: meterName(m) }),
            body: t("{name}: {remaining} left (below {threshold}).", {
              name,
              remaining: formatAmount(m.kind.value, m.kind.unit),
              threshold: formatAmount(rule.threshold, m.kind.unit),
            }),
          });
        }
        continue;
      }

      // --- unlimited spend meter reaches the user's budget ---
      if (m.kind.type === "amount" && m.kind.limit === undefined) {
        const rule = spendCapRuleFor(overrides, v.account.id, m);
        if (rule?.enabled && m.kind.used >= rule.threshold) {
          events.push({
            ruleId: `${v.account.id}|${key}|spend-over`,
            cycleKey: `${v.account.id}:${key}:cap:${m.resetsAt ?? monthKey(now)}:${rule.threshold}`,
            kind: "spend-over",
            accountId: v.account.id,
            title: t("{meter} reached budget", { meter: meterName(m) }),
            body: t("{name}: spent {used} of {limit}.", {
              name,
              used: formatAmount(m.kind.used, m.kind.unit),
              limit: formatAmount(rule.threshold, m.kind.unit),
            }),
          });
        }
        continue;
      }

      const f = usedFraction(m);
      if (f === undefined) continue;
      const cd = countdown(m.resetsAt, now);
      // A snapshot whose reset time has passed describes the previous cycle; don't alert on it.
      if (cd?.elapsed && v.source === "auto") continue;
      const ov = overrideFor(overrides, v.account.id, m);

      // --- usage over threshold ---
      if (!(ov && !ov.enabled)) {
        const thresholds = ov ? [ov.threshold] : settings.thresholds;
        const crossed = thresholds
          .filter((th) => f >= th)
          .sort((a, b) => a - b);
        if (crossed.length > 0) {
          const top = crossed[crossed.length - 1];
          const ck = cycleKey(v.account.id, m);
          const idOf = (th: number) =>
            `${v.account.id}|${key}|usage-over|${th}`;
          events.push({
            ruleId: idOf(top),
            cycleKey: ck,
            kind: "usage-over",
            accountId: v.account.id,
            title: t("{meter} at {pct}", {
              meter: meterName(m),
              pct: pctText(f),
            }),
            body:
              cd && !cd.elapsed
                ? t("{name}: resets in {time}.", {
                    name,
                    time: formatCountdown(cd.label),
                  })
                : name,
            alsoMarkFired: crossed
              .slice(0, -1)
              .map((th) => ({ ruleId: idOf(th), cycleKey: ck })),
          });
        }
      }

      // --- pace will exhaust this window before it resets ---
      const forecast = v.forecasts?.[key];
      const forecastAt =
        forecast?.kind === "measured" ? forecast.at : undefined;
      if (
        settings.paceExhaust &&
        !(ov && !ov.enabled) &&
        f < USED_UP &&
        typeof forecastAt === "number" &&
        Number.isFinite(forecastAt) &&
        forecastAt > now.getTime()
      ) {
        const c = countdown(new Date(forecastAt).toISOString(), now);
        if (c && !c.elapsed) {
          events.push({
            ruleId: `${v.account.id}|${key}|pace-exhaust`,
            cycleKey: cycleKey(v.account.id, m),
            kind: "pace-exhaust",
            accountId: v.account.id,
            title: t("{meter} running fast", { meter: meterName(m) }),
            body: t("{name}: runs out in {time} at this pace.", {
              name,
              time: formatCountdown(c.label),
            }),
          });
        }
      }

      // --- a used-up time window: remind at its expected reset time, without claiming recovery ---
      // The only reset notice. It starts once a window reads 100%; an unused or partly used
      // window never gets one, even though an idle rolling window keeps reporting a reset time
      // a full window ahead. The dispatcher withdraws a pending notice once nothing asks for it.
      const resetAt = m.resetsAt ? Date.parse(m.resetsAt) : NaN;
      if (
        settings.windowReset &&
        cd &&
        !cd.elapsed &&
        Number.isFinite(resetAt) &&
        f >= USED_UP &&
        !(ov && !ov.enabled)
      ) {
        events.push({
          ruleId: `${v.account.id}|${key}|window-reset`,
          cycleKey: cycleKey(v.account.id, m),
          kind: "window-reset",
          accountId: v.account.id,
          title: t("{meter} reset time reached", { meter: meterName(m) }),
          body: t(
            "{name}: the expected reset time has arrived. Refresh to confirm your quota.",
            {
              name,
            },
          ),
          at: resetAt,
        });
      }
    }
  }
  return events;
}

/**
 * Usage-over rules whose meter has no reset time and whose usage is clearly back below the
 * threshold (e.g. a replaced key or a raised limit) can be re-armed, so a later crossing alerts
 * again. Meters with a reset time already get a fresh cycle key on reset.
 */
export function rearmableAlerts(input: {
  views: AccountView[];
  settings: AlertSettings;
  overrides: AlertRule[];
}): { ruleId: string; cycleKey: string }[] {
  const { views, settings, overrides } = input;
  if (!settings.enabled) return [];
  const out: { ruleId: string; cycleKey: string }[] = [];
  for (const v of views) {
    if (v.source === "legacy") continue;
    if (v.paused) continue;
    for (const m of v.snapshot?.meters ?? []) {
      if (m.resetsAt) continue;
      const f = usedFraction(m);
      if (f === undefined) continue;
      const ov = overrideFor(overrides, v.account.id, m);
      if (ov && !ov.enabled) continue;
      const thresholds = ov ? [ov.threshold] : settings.thresholds;
      const key = meterKey(m);
      const ck = cycleKey(v.account.id, m);
      for (const th of thresholds) {
        if (f === 0 || f < th - REARM_HYSTERESIS) {
          out.push({
            ruleId: `${v.account.id}|${key}|usage-over|${th}`,
            cycleKey: ck,
          });
        }
      }
    }
  }
  return out;
}
