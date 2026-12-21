import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { applySpendCap, meterKey } from '@/alerts/evaluate';
import { elapsedFraction, level, usedFraction } from '@/core/meter-utils';
import type { Meter } from '@/core/types';
import { useT } from '@/i18n';
import type { AccountView } from '@/data/summary';
import { usePreferences } from '@/providers/preferences';
import { useTheme } from '@/hooks/use-theme';
import {
  burnSummaryText,
  forecastText,
  meterTitle,
  resetShort,
  resetText,
  useLevelColor,
} from '@/ui/meter-text';
import { windowFor, WindowBar } from '@/ui/window-bar';
import { Notice } from '@/ui/notice';

/** Above this font scale a one-line row stops fitting; the compact row stacks instead. */
const STACK_AT_FONT_SCALE = 1.3;

export function MeterRow({
  meter,
  now,
  view,
  compact = false,
}: {
  meter: Meter;
  now: Date;
  view?: AccountView;
  /** overview card: one line per meter (name, bar, used %, countdown) */
  compact?: boolean;
}) {
  const t = useT();
  const theme = useTheme();
  const effective = applySpendCap(meter, view?.spendCaps?.[meterKey(meter)]);
  const forecast = view ? forecastText(view, effective, now, t) : undefined;
  const burn = view && !compact ? burnSummaryText(view, effective, t) : undefined;
  const color = useLevelColor(level(usedFraction(effective)));
  const reset = resetText(effective, now, t);
  const window = windowFor(effective, t);
  if (compact) {
    return <CompactMeterRow meter={effective} now={now} forecast={forecast} color={color} />;
  }
  return (
    <View style={styles.row}>
      <ThemedText type="smallBold" style={styles.detailTitle}>
        {meterTitle(effective, t)}
      </ThemedText>
      <WindowBar
        fraction={window.fraction}
        color={color}
        used={window.used}
        remaining={window.remaining}
        label={window.label}
        pace={elapsedFraction(effective, now)}
      />
      {reset ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.number}>
          {reset}
        </ThemedText>
      ) : null}
      {burn ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.number}>
          {burn}
        </ThemedText>
      ) : null}
      {forecast ? <Notice color={theme.warn}>{forecast}</Notice> : null}
    </View>
  );
}

/**
 * Used share only: remaining is its complement and the details screen shows both. The thin
 * tick on the bar is where an even pace would be by now.
 */
function CompactMeterRow({
  meter,
  now,
  forecast,
  color,
}: {
  meter: Meter;
  now: Date;
  forecast?: string;
  color: string;
}) {
  const t = useT();
  const theme = useTheme();
  const { meterDisplay } = usePreferences();
  const title = meterTitle(meter, t);
  const fraction = usedFraction(meter);
  const window = windowFor(meter, t);
  const remaining = meterDisplay === 'remaining' && fraction !== undefined;
  const shownFraction = remaining ? Math.max(0, 1 - fraction) : fraction;
  const value =
    shownFraction === undefined ? window.used : `${Math.round(Math.max(0, shownFraction) * 100)}%`;
  const reset = resetText(meter, now, t);
  const short = resetShort(meter, now, t);
  const valueColor = fraction !== undefined && fraction >= 0.6 ? color : theme.text;
  const label = [
    title,
    fraction === undefined
      ? `${window.label ?? t('used')} ${window.used}`
      : `${remaining ? t('Remaining') : t('used')} ${value}`,
    reset,
    forecast,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <CompactRow
      title={remaining ? `${title} · ${t('Remaining')}` : title}
      fraction={shownFraction}
      color={color}
      pace={remaining ? undefined : elapsedFraction(meter, now)}
      value={value}
      valueColor={valueColor}
      trailing={short}
      trailingLong={reset}
      accessibilityLabel={label}
    >
      {forecast ? <Notice color={theme.warn}>{forecast}</Notice> : null}
    </CompactRow>
  );
}

/**
 * The overview's one-line row: name, bar, value, a short trailing text (countdown or band).
 * Shared by quota meters and the reset odds so their columns line up. Stacks into three lines
 * at large font scales.
 */
export function CompactRow({
  title,
  fraction,
  color,
  pace,
  value,
  valueColor,
  trailing,
  trailingLong,
  accessibilityLabel,
  children,
}: {
  title: string;
  /** 0..1 bar fill; no bar when undefined (balances) */
  fraction?: number;
  color: string;
  pace?: number;
  value: string;
  valueColor: string;
  trailing?: string;
  /** what the stacked layout prints instead of `trailing` (e.g. the full reset sentence) */
  trailingLong?: string;
  accessibilityLabel: string;
  children?: ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= STACK_AT_FONT_SCALE;
  const bar =
    fraction === undefined ? null : (
      <WindowBar fraction={fraction} color={color} used="" pace={pace} bare />
    );
  const long = trailingLong ?? trailing;

  return (
    <View accessible accessibilityLabel={accessibilityLabel} style={styles.compact}>
      {stacked ? (
        <View style={styles.stack}>
          <View style={styles.line}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
              {title}
            </ThemedText>
            <ThemedText type="smallBold" style={[styles.number, { color: valueColor }]}>
              {value}
            </ThemedText>
          </View>
          {bar}
          {long ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.number}>
              {long}
            </ThemedText>
          ) : null}
        </View>
      ) : (
        <View style={styles.line}>
          <ThemedText
            type="small"
            themeColor="textSecondary"
            numberOfLines={1}
            // without a bar (balances) the name may take the free width
            style={bar ? styles.title : styles.flex}
          >
            {title}
          </ThemedText>
          {bar ? <View style={styles.flex}>{bar}</View> : null}
          <ThemedText
            type="smallBold"
            numberOfLines={1}
            style={[styles.number, styles.value, { color: valueColor }]}
          >
            {value}
          </ThemedText>
          <ThemedText
            type="small"
            themeColor="textSecondary"
            numberOfLines={1}
            style={[styles.number, styles.reset]}
          >
            {trailing ?? ''}
          </ThemedText>
        </View>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: Spacing.one, paddingVertical: Spacing.half },
  detailTitle: { marginBottom: Spacing.half },
  number: { fontVariant: ['tabular-nums'] },
  compact: { gap: Spacing.half },
  stack: { gap: Spacing.one },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 24 },
  flex: { flex: 1, minWidth: 0 },
  // a minimum, not a fixed width: a longer name widens its own column instead of being cut off
  title: { minWidth: 88, flexShrink: 0 },
  value: { minWidth: 40, textAlign: 'right', flexShrink: 0 },
  reset: { minWidth: 52, textAlign: 'right', flexShrink: 0 },
});
