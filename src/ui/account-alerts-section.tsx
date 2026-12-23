import { useRef, useState } from "react";
import { View } from "react-native";

import {
  balanceLowRuleFor,
  choiceFor,
  spendCapRuleFor,
  type OverrideChoice,
} from "@/alerts/evaluate";
import { Section } from "@/components/section";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { usedFraction } from "@/core/meter-utils";
import type { Meter } from "@/core/types";
import type { AlertRule } from "@/db/repos";
import { useTheme } from "@/hooks/use-theme";
import { useT } from "@/i18n";
import { Field, Segmented } from "@/ui/controls";
import { meterTitle } from "@/ui/meter-text";
import {
  formatPositiveNumberInput,
  parsePositiveNumberInput,
} from "@/ui/number-input";

const keyOf = (m: Meter) =>
  `${m.id}:${m.scope.type === "model" ? m.scope.name : ""}`;

export function AccountAlertsSection({
  accountId,
  meters,
  rules,
  onSetRatioOverride,
  onSetThresholdRule,
}: {
  accountId: string;
  meters: Meter[];
  rules: AlertRule[];
  onSetRatioOverride: (v: { meter: Meter; choice: OverrideChoice }) => void;
  onSetThresholdRule: (v: {
    meter: Meter;
    kind: "balance-low" | "spend-over";
    threshold: number | null;
  }) => void;
}) {
  const t = useT();
  const ratio = meters.filter((m) => usedFraction(m) !== undefined);
  const balances = meters.filter(
    (m): m is Meter & { kind: Extract<Meter["kind"], { type: "balance" }> } =>
      m.kind.type === "balance",
  );
  const unlimited = meters.filter(
    (m): m is Meter & { kind: Extract<Meter["kind"], { type: "amount" }> } =>
      m.kind.type === "amount" && m.kind.limit === undefined,
  );
  if (ratio.length === 0 && balances.length === 0 && unlimited.length === 0)
    return null;

  const options: { value: OverrideChoice; label: string }[] = [
    { value: "default", label: t("Default") },
    { value: "off", label: t("Off") },
    ...[0.7, 0.8, 0.9, 0.95].map((v) => ({
      value: v as OverrideChoice,
      label: `${Math.round(v * 100)}%`,
    })),
  ];

  return (
    <Section title={t("Alerts")}>
      {ratio.map((m) => (
        <View key={keyOf(m)} style={{ gap: Spacing.two }}>
          <ThemedText type="smallBold">{meterTitle(m, t)}</ThemedText>
          <Segmented
            options={options}
            label={meterTitle(m, t)}
            value={choiceFor(rules, accountId, m)}
            onChange={(choice) => onSetRatioOverride({ meter: m, choice })}
          />
        </View>
      ))}
      {balances.map((m) => {
        const threshold = balanceLowRuleFor(rules, accountId, m)?.threshold;
        return (
          <View key={keyOf(m)} style={{ gap: Spacing.two }}>
            <ThemedText type="smallBold">{meterTitle(m, t)}</ThemedText>
            <ThresholdField
              key={`${keyOf(m)}:${threshold ?? "off"}`}
              label={t("Low balance alert ({unit})", { unit: m.kind.unit })}
              placeholder={t("Off")}
              threshold={threshold}
              onCommit={(next) =>
                onSetThresholdRule({
                  meter: m,
                  kind: "balance-low",
                  threshold: next,
                })
              }
            />
          </View>
        );
      })}
      {unlimited.map((m) => {
        const threshold = spendCapRuleFor(rules, accountId, m)?.threshold;
        return (
          <View key={keyOf(m)} style={{ gap: Spacing.two }}>
            <ThemedText type="smallBold">{meterTitle(m, t)}</ThemedText>
            <ThresholdField
              key={`${keyOf(m)}:${threshold ?? "off"}`}
              label={t("Budget limit ({unit})", { unit: m.kind.unit })}
              placeholder={t("Optional")}
              threshold={threshold}
              onCommit={(next) =>
                onSetThresholdRule({
                  meter: m,
                  kind: "spend-over",
                  threshold: next,
                })
              }
            />
          </View>
        );
      })}
    </Section>
  );
}

function ThresholdField({
  label,
  placeholder,
  threshold,
  onCommit,
}: {
  label: string;
  placeholder: string;
  threshold?: number;
  onCommit: (threshold: number | null) => void;
}) {
  const t = useT();
  const theme = useTheme();
  const [text, setText] = useState(() =>
    threshold !== undefined ? formatPositiveNumberInput(threshold) : "",
  );
  const last = useRef<number | null>(threshold ?? null);
  const parsed = parsePositiveNumberInput(text);
  const commit = () => {
    if (parsed.type === "invalid") return;
    const next = parsed.type === "valid" ? parsed.value : null;
    if (next === last.current) return;
    last.current = next;
    onCommit(next);
  };
  return (
    <View style={{ gap: Spacing.one }}>
      <Field
        label={label}
        value={text}
        onChangeText={setText}
        onBlur={commit}
        onSubmitEditing={commit}
        keyboardType="decimal-pad"
        returnKeyType="done"
        placeholder={placeholder}
      />
      {parsed.type === "invalid" ? (
        <ThemedText
          type="small"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{ color: theme.bad }}
        >
          {t("Enter a number greater than 0, or leave blank to clear.")}
        </ThemedText>
      ) : null}
    </View>
  );
}
