import { formatCountdown } from "@/core/format";
import { countdown, level, type UsageLevel } from "@/core/meter-utils";
import type { AccountView } from "@/data/summary";
import { t as translate } from "@/i18n";
import { widgetProps } from "@/widgets/sync";
import type { WidgetAccount } from "@/widgets/usage-widget";

export interface AndroidWidgetMeter {
  /** translated window name, e.g. "5-hour window" / "5 小时窗口" */
  label: string;
  /** short form for tight layouts, e.g. "5h" / "Week" */
  short: string;
  /** used fraction 0..1+, or -1 when the meter has no ratio */
  used: number;
  /** display text, e.g. "72%" or "—" */
  pctText: string;
  level: UsageLevel;
  /** epoch ms of the next reset; omitted when there is no upcoming reset */
  resetsAt?: number;
  /** true when the reset time has passed and these are the last confirmed usage figures */
  due?: boolean;
  /** short localized countdown, e.g. "2h15m", the due label once passed, or "" with no reset */
  resetText: string;
}

export interface AndroidWidgetAccount {
  name: string;
  meters: AndroidWidgetMeter[];
  /** Snapshot observation time; optional to keep version 1 stored payloads compatible. */
  observedAt?: number;
  freshness?: WidgetAccount["freshness"];
  staleAt?: number;
  lastReadText?: string;
  freshnessText?: string;
}

export interface AndroidWidgetPayload {
  version: 1;
  /** epoch ms when the payload was built */
  updatedAt: number;
  /** translated refresh action label */
  refreshLabel: string;
  emptyText: string;
  resetsLabel: string;
  dueLabel: string;
  staleLabel?: string;
  failedLabel?: string;
  accounts: AndroidWidgetAccount[];
}

/** Countdown without spaces for the future resets; the caller handles due resets. */
function shortReset(
  resetsAt: number | undefined,
  now: number,
  t: typeof translate,
): string {
  if (resetsAt === undefined) return "";
  // An ISO date produced from a finite widget reset always has a countdown.
  const c = countdown(new Date(resetsAt).toISOString(), new Date(now))!;
  return formatCountdown(c.label, t).replace(/\s+/g, "");
}

/**
 * Payload for the Android home screen widget. Shares ranking and filtering with the iOS widget
 * (`widgetProps`): paused and manual accounts are dropped, each account keeps its two tightest
 * windows, and accounts are ordered by attention. Display copy is baked in because the native
 * widget cannot reach the app's i18n dictionary.
 */
export function buildAndroidWidgetPayload(
  views: AccountView[],
  now: Date,
  t: typeof translate = translate,
): AndroidWidgetPayload {
  const at = now.getTime();
  const props = widgetProps(views, at, t);
  return {
    version: 1,
    updatedAt: at,
    refreshLabel: t("Refresh"),
    emptyText: props.emptyText,
    resetsLabel: props.resetsLabel,
    dueLabel: props.dueLabel,
    staleLabel: props.staleLabel,
    failedLabel: props.failedLabel,
    accounts: props.accounts.map((account) => ({
      name: account.name,
      observedAt: account.observedAt,
      freshness: account.freshness,
      staleAt: account.staleAt,
      lastReadText: account.lastReadText,
      freshnessText: account.freshnessText,
      meters: account.meters.map((meter) => {
        const used = Number.isFinite(meter.used) ? meter.used : -1;
        const resetsAt = meter.resetsAt;
        const due =
          meter.due === true || (resetsAt !== undefined && resetsAt <= at);
        return {
          label: meter.label,
          short: meter.short,
          used,
          pctText: used < 0 ? "—" : `${Math.round(used * 100)}%`,
          level: used < 0 ? "unknown" : level(used),
          ...(resetsAt !== undefined && !due ? { resetsAt } : {}),
          ...(due ? { due: true } : {}),
          resetText: due ? props.dueLabel : shortReset(resetsAt, at, t),
        };
      }),
    })),
  };
}
