import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { formatAgo, formatPlan } from '@/core/format';
import { usedFraction, visibleMeters } from '@/core/meter-utils';
import type { Meter } from '@/core/types';
import { accountFreshness } from '@/data/freshness';
import { safeRefreshMessage } from '@/data/refresh-summary';
import { deriveStatus, type AccountView } from '@/data/summary';
import { useTheme } from '@/hooks/use-theme';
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
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const status = deriveStatus(view);
  const freshness = accountFreshness(view, now.getTime());
  const failureKind =
    view.health?.errorKind ??
    (status.kind === 'authExpired'
      ? 'invalid-credential'
      : status.kind === 'unsupported'
        ? 'unsupported'
        : status.kind === 'stale'
          ? 'network'
          : undefined);
  const failureMessage =
    freshness.kind === 'failed' || (freshness.kind === 'stale' && status.kind === 'stale')
      ? safeRefreshMessage(failureKind, status.message)
      : undefined;
  const meters = visibleMeters(view.snapshot?.meters ?? []);
  const readingLabel =
    freshness.kind === 'stale' || freshness.kind === 'failed'
      ? freshness.observedAt !== undefined
        ? t('Cached reading · {ago}', {
            ago: formatAgo(freshness.observedAt, now.getTime(), t),
          })
        : meters.length > 0
          ? t('Reading time unavailable')
          : undefined
      : freshness.kind === 'missing' && meters.length > 0
        ? t('Reading time unavailable')
        : undefined;
  // a relay is known by its own site name, not the generic "API relay"
  const name =
    view.meta?.id === 'relay' ? view.account.label : (view.meta?.name ?? view.account.providerId);
  // a different user label and the plan sit under the name; paused is a pill on the right
  const label = view.account.label !== name ? view.account.label : undefined;
  const plan = view.snapshot?.plan ? formatPlan(view.snapshot.plan) : view.account.manual?.planName;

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
    <View
      style={[styles.root, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}
    >
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${view.account.label}`}
        onPress={onPress}
        scaleTo={0.985}
      >
        <View style={[styles.content, view.paused ? styles.paused : undefined]}>
          {/* One compact header bar: identity on the left, quiet status marks on the right. */}
          <View style={styles.header}>
            <ProviderIcon providerId={view.account.providerId} label={name} size={22} />
            <View style={styles.identity}>
              <ThemedText type="cardTitle" numberOfLines={1} style={styles.shrink}>
                {name}
              </ThemedText>
              {label || plan ? (
                <View style={styles.meta}>
                  {label ? (
                    <ThemedText
                      type="caption"
                      themeColor="textSecondary"
                      numberOfLines={1}
                      style={styles.shrink}
                    >
                      {label}
                    </ThemedText>
                  ) : null}
                  {plan ? (
                    <View
                      style={[
                        styles.pill,
                        { backgroundColor: theme.backgroundSelected, borderColor: theme.border },
                      ]}
                    >
                      <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                        {plan}
                      </ThemedText>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
            <View style={styles.trailing}>
              {view.favorite ? (
                <ThemedText type="small" style={{ color: theme.warn }}>
                  ★
                </ThemedText>
              ) : null}
              {view.paused ? (
                <View
                  style={[
                    styles.pill,
                    { backgroundColor: theme.backgroundSelected, borderColor: theme.border },
                  ]}
                >
                  <ThemedText type="caption" themeColor="textSecondary">
                    {t('Paused')}
                  </ThemedText>
                </View>
              ) : null}
              <View style={styles.badgeWrap}>
                <StatusBadge
                  status={{ ...status, lastSuccessAt: freshness.observedAt }}
                  now={now}
                />
              </View>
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
                  : failureMessage
                    ? t(failureMessage)
                    : t('No usage data.')}
            </ThemedText>
          )}
          {readingLabel ? (
            <ThemedText type="caption" themeColor="textSecondary">
              {readingLabel}
            </ThemedText>
          ) : null}
          {meters.length > 0 && failureMessage ? (
            <ThemedText type="caption" themeColor="textSecondary">
              {t(failureMessage)}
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
          style={[
            styles.toggle,
            { backgroundColor: theme.backgroundSelected, borderColor: theme.border },
          ]}
        >
          <ThemedText type="caption" themeColor="textSecondary">
            {toggleLabel}
          </ThemedText>
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    borderWidth: 1,
    borderRadius: Radius.card,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  content: { gap: Spacing.two },
  paused: { opacity: 0.72 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  identity: { flex: 1, minWidth: 0, gap: Spacing.half },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  shrink: { flexShrink: 1 },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.one,
    flexShrink: 1,
  },
  badgeWrap: { justifyContent: 'center' },
  pill: {
    borderWidth: 1,
    borderRadius: Radius.pill,
    paddingHorizontal: Spacing.two,
    paddingVertical: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meters: { gap: Spacing.one },
  toggle: {
    alignSelf: 'flex-start',
    minHeight: 28,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two + Spacing.half,
    borderWidth: 1,
    borderRadius: Radius.pill,
  },
});
