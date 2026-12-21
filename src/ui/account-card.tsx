import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatAgo, formatPlan } from '@/core/format';
import { usedFraction, visibleMeters } from '@/core/meter-utils';
import type { Meter } from '@/core/types';
import { deriveStatus, type AccountView } from '@/data/summary';
import { useT } from '@/i18n';
import { haptics } from '@/ui/haptics';
import { MeterRow } from '@/ui/meter-row';
import { PressableScale } from '@/ui/motion';
import { ProviderIcon } from '@/ui/provider-icon';
import { StatusBadge } from '@/ui/status-badge';

export { forecastText, meterTitle, renewalInfo, resetText } from '@/ui/meter-text';

const keyOf = (id: string, model?: string) => `${id}:${model ?? ''}`;

export const MAX_COMPACT_METERS = 3;

/**
 * Highest used fraction first. Equal fractions keep the provider's original order (and meters
 * without a fraction, such as balances, come last in that same order), so cards don't reshuffle
 * on every refresh.
 */
function rankMeters(meters: Meter[]): Meter[] {
  const fraction = (meter: Meter) => {
    const value = usedFraction(meter);
    return value !== undefined && Number.isFinite(value) ? value : -Infinity;
  };
  return meters
    .map((meter, index) => ({ meter, index, fraction: fraction(meter) }))
    .sort((a, b) => (a.fraction === b.fraction ? a.index - b.index : b.fraction - a.fraction))
    .map((entry) => entry.meter);
}

export function AccountCard({
  view,
  now,
  onPress,
  footer,
}: {
  view: AccountView;
  now: Date;
  onPress: () => void;
  /** extra line under the meters, e.g. the Codex reset odds */
  footer?: ReactNode;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const status = deriveStatus(view);
  const meters = visibleMeters(view.snapshot?.meters ?? []);
  // a relay is known by its own site name, not the generic "API relay"
  const name =
    view.meta?.id === 'relay' ? view.account.label : (view.meta?.name ?? view.account.providerId);
  // separate texts, spaced by the header's gap rather than joined with a separator
  const subtitle = [
    view.account.label !== name ? view.account.label : undefined,
    // a reported plan is tidied up; a name the user typed is shown as typed
    view.snapshot?.plan ? formatPlan(view.snapshot.plan) : view.account.manual?.planName,
    view.paused ? t('Paused') : undefined,
  ].filter((x): x is string => !!x);

  const folded = meters.length > MAX_COMPACT_METERS;
  const ordered = folded ? rankMeters(meters) : meters;
  const hiddenCount = meters.length - MAX_COMPACT_METERS;
  const shownMeters = folded && !expanded ? ordered.slice(0, MAX_COMPACT_METERS) : ordered;
  const toggleLabel = folded
    ? expanded
      ? t('Show less')
      : t('+{n} more', { n: hiddenCount })
    : '';

  return (
    <View style={styles.root}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${view.account.label}`}
        onPress={onPress}
        scaleTo={0.985}
      >
        <View style={[styles.content, view.paused ? styles.paused : undefined]}>
          {/* One header line; it wraps instead of truncating when large fonts need the room. */}
          <View style={styles.header}>
            <ProviderIcon providerId={view.account.providerId} label={name} size={20} />
            <ThemedText type="default" numberOfLines={1} style={[styles.shrink, styles.name]}>
              {name}
            </ThemedText>
            {subtitle.map((part) => (
              <ThemedText
                key={part}
                type="small"
                themeColor="textSecondary"
                numberOfLines={1}
                style={styles.shrink}
              >
                {part}
              </ThemedText>
            ))}
            {/* a problem shows as plain text; the plan end lives on the details screen */}
            <View style={styles.trailing}>
              <StatusBadge status={status} now={now} />
            </View>
          </View>

          {meters.length > 0 ? (
            <View style={styles.meters}>
              {shownMeters.map((m) => (
                <MeterRow
                  key={keyOf(m.id, m.scope.type === 'model' ? m.scope.name : undefined)}
                  meter={m}
                  now={now}
                  view={view}
                  compact
                />
              ))}
            </View>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              {status.kind === 'authExpired'
                ? t('Open this account to sign in again.')
                : status.kind === 'pending'
                  ? t('Tap refresh to load usage.')
                  : status.message
                    ? t(status.message)
                    : t('No usage data.')}
            </ThemedText>
          )}
          {status.lastSuccessAt &&
          (status.kind === 'stale' ||
            status.kind === 'error' ||
            status.kind === 'authExpired' ||
            now.getTime() - status.lastSuccessAt > 6 * 60 * 60 * 1000) ? (
            <ThemedText type="small" themeColor="textSecondary">
              {t('Updated {ago}', { ago: formatAgo(status.lastSuccessAt, now.getTime(), t) })}
            </ThemedText>
          ) : null}
          {footer}
        </View>
      </PressableScale>
      {folded ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={toggleLabel}
          accessibilityState={{ expanded }}
          hitSlop={{ top: 6, bottom: 6 }}
          scaleTo={0.98}
          onPress={() => {
            haptics.tap();
            setExpanded((value) => !value);
          }}
          style={styles.toggle}
        >
          <ThemedText type="small" themeColor="textSecondary">
            {toggleLabel}
          </ThemedText>
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: Spacing.one },
  content: { gap: Spacing.two },
  paused: { opacity: 0.72 },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.two,
    rowGap: Spacing.one,
  },
  shrink: { flexShrink: 1 },
  name: { fontWeight: 700 },
  trailing: {
    marginLeft: 'auto',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.one,
  },
  meters: { gap: Spacing.one },
  toggle: {
    alignSelf: 'flex-start',
    minHeight: 32,
    justifyContent: 'center',
    paddingVertical: Spacing.one,
  },
});
