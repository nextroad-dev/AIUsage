import { ScrollView, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { usedFraction, WARN_AT } from '@/core/meter-utils';
import { deriveStatus, type AccountView } from '@/data/summary';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { PROVIDER_GROUPS } from '@/providers/groups';
import { providerById, type ProviderMeta } from '@/providers/registry';
import { matchProviders } from '@/providers/search';
import { haptics } from '@/ui/haptics';
import { PressableScale } from '@/ui/motion';

export type OverviewFilter =
  'all' | 'favorites' | 'attention' | 'subscriptions' | 'platforms' | 'relays';

const groupIds = (key: string): Set<string> =>
  new Set(PROVIDER_GROUPS.find((group) => group.key === key)?.ids ?? []);

const SUBSCRIPTION_IDS = groupIds('subscriptions');
const PLATFORM_IDS = groupIds('platforms');
const SIX_HOURS = 6 * 60 * 60 * 1000;

function needsAttention(view: AccountView, nowMs?: number): boolean {
  const status = deriveStatus(view);
  const kind = status.kind;
  if (kind === 'authExpired' || kind === 'error' || kind === 'unsupported' || kind === 'stale') {
    return true;
  }
  const reference = nowMs ?? Date.parse(view.snapshot?.fetchedAt ?? '');
  if (
    status.lastSuccessAt !== undefined &&
    Number.isFinite(reference) &&
    reference - status.lastSuccessAt > SIX_HOURS
  ) {
    return true;
  }
  if (
    Object.values(view.forecasts ?? {}).some(
      (forecast) => forecast?.kind === 'measured' && Number.isFinite(forecast.at),
    )
  ) {
    return true;
  }
  return (view.snapshot?.meters ?? []).some((meter) => {
    const fraction = usedFraction(meter);
    return fraction !== undefined && fraction >= WARN_AT;
  });
}

function isLegacySubscription(view: AccountView): boolean {
  return (
    view.source === 'legacy' ||
    view.account.authMethod === 'manual' ||
    view.account.authMethod === 'webviewSession' ||
    !!view.account.manual
  );
}

/** Narrow the overview cards to one category. Order is always preserved. */
export function filterOverviewViews(
  views: AccountView[],
  filter: OverviewFilter,
  nowMs?: number,
): AccountView[] {
  switch (filter) {
    case 'all':
      return views;
    case 'favorites':
      return views.filter((view) => !!view.favorite);
    case 'attention':
      return views.filter((view) => needsAttention(view, nowMs));
    case 'subscriptions':
      return views.filter(
        (view) => SUBSCRIPTION_IDS.has(view.account.providerId) || isLegacySubscription(view),
      );
    case 'platforms':
      return views.filter(
        (view) =>
          PLATFORM_IDS.has(view.account.providerId) || view.account.providerId === 'custom-spec',
      );
    case 'relays':
      return views.filter((view) => view.account.providerId === 'relay');
  }
}

/** Local-only search, composed after the category filter without changing card order. */
export function searchOverviewViews(
  views: AccountView[],
  query: string,
  displayName: (provider: ProviderMeta) => string = (provider) => provider.name,
): AccountView[] {
  const q = query.trim().toLowerCase();
  if (!q) return views;
  return views.filter((view) => {
    if (view.account.label.toLowerCase().includes(q)) return true;
    const meta = view.meta ?? providerById(view.account.providerId);
    return meta
      ? matchProviders([meta], query, displayName).length > 0
      : view.account.providerId.toLowerCase().includes(q);
  });
}

/**
 * Compact pill tabs above the overview cards. Only categories with at least one account appear,
 * plus All and Favorites (and Needs attention only when something needs it), so the strip never
 * offers an empty category.
 */
export function OverviewFilterBar({
  views,
  value,
  onChange,
  nowMs,
}: {
  views: AccountView[];
  value: OverviewFilter;
  onChange: (v: OverviewFilter) => void;
  nowMs?: number;
}) {
  const t = useT();
  const theme = useTheme();

  const chips: { id: OverviewFilter; label: string }[] = [
    { id: 'all', label: t('All') },
    { id: 'favorites', label: t('Favorites') },
  ];
  if (filterOverviewViews(views, 'attention', nowMs).length > 0)
    chips.push({ id: 'attention', label: t('Needs attention') });
  if (filterOverviewViews(views, 'subscriptions').length > 0)
    chips.push({ id: 'subscriptions', label: t('Subscriptions') });
  if (filterOverviewViews(views, 'platforms').length > 0)
    chips.push({ id: 'platforms', label: t('Open platforms') });
  if (filterOverviewViews(views, 'relays').length > 0)
    chips.push({ id: 'relays', label: t('Relays') });

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      style={styles.scroll}
    >
      {chips.map((chip) => {
        const selected = chip.id === value;
        return (
          <PressableScale
            key={chip.id}
            accessibilityRole="tab"
            accessibilityLabel={chip.label}
            accessibilityState={{ selected }}
            scaleTo={0.95}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => {
              if (selected) return;
              haptics.select();
              onChange(chip.id);
            }}
            style={[
              styles.chip,
              {
                backgroundColor: selected ? theme.primary : theme.backgroundElement,
                borderColor: selected ? theme.primary : theme.border,
              },
            ]}
          >
            <ThemedText
              type={selected ? 'smallBold' : 'small'}
              style={{
                color: selected ? theme.onPrimary : theme.textSecondary,
              }}
            >
              {chip.label}
            </ThemedText>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: { gap: Spacing.two, paddingVertical: Spacing.half },
  chip: {
    minHeight: 44,
    paddingVertical: Spacing.one,
    borderRadius: Radius.pill,
    borderWidth: 1,
    paddingHorizontal: Spacing.three - Spacing.one,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
