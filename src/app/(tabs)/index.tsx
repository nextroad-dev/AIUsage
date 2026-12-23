import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Band } from '@/components/section';
import { Screen } from '@/components/screen';
import { ScreenHeader } from '@/components/screen-header';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatAgo, formatAmount, formatDate } from '@/core/format';
import { convertCurrencyTotals, DEFAULT_CURRENCY_DISPLAY } from '@/data/prices';
import { lastUpdated, nextRenewal, orderViews, subscriptionTotals } from '@/data/summary';
import {
  useAccountViews,
  useCurrencyDisplay,
  useNow,
  useRefreshAll,
  useServices,
} from '@/data/hooks';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { AccountCard } from '@/ui/account-card';
import { AccountCardSkeleton } from '@/ui/account-card-skeleton';
import { Button, Field } from '@/ui/controls';
import { HeaderButton } from '@/ui/header-button';
import { RefreshButton } from '@/ui/refresh-button';
import { summarizeCycle, type RefreshSummary } from '@/data/refresh-summary';
import { haptics } from '@/ui/haptics';
import { RefreshNotice } from '@/ui/refresh-notice';
import { UpdateNotice } from '@/ui/update-notice';
import { useUpdateNotice } from '@/data/update-check';
import { ResetChanceLine } from '@/ui/reset-chance-line';
import { useCodexResetPreference } from '@/data/codex-reset/preferences';
import { enterFade, enterItem, exitFade, layoutShift } from '@/ui/motion';
import {
  filterOverviewViews,
  searchOverviewViews,
  OverviewFilterBar,
  type OverviewFilter,
} from '@/ui/overview-filter';

export default function OverviewScreen() {
  const router = useRouter();
  const theme = useTheme();
  const t = useT();
  const now = useNow();
  const resetOdds = useCodexResetPreference();
  const services = useServices();
  const views = useAccountViews();
  const currencyDisplay = useCurrencyDisplay().data ?? DEFAULT_CURRENCY_DISPLAY;
  const refresh = useRefreshAll();
  const update = useUpdateNotice();
  const [filter, setFilter] = useState<OverviewFilter>('all');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<RefreshSummary>();
  const [refreshError, setRefreshError] = useState(false);
  // only a pull shows the pull spinner; the refresh on open and the header button have their own
  const [pulling, setPulling] = useState(false);
  const closeNotice = useCallback(() => setNotice(undefined), []);

  // A pull or the refresh button reports what it did: how many accounts updated, or which ones
  // failed and why. The automatic refresh on open stays silent.
  const refreshNow = (source: 'button' | 'pull') => {
    // a refresh already running (e.g. the one on open) is not doubled up
    if (refresh.isPending) return;
    setNotice(undefined);
    setRefreshError(false);
    if (source === 'pull') setPulling(true);
    refresh.mutate(
      { force: true },
      {
        onSettled: () => setPulling(false),
        onError: () => {
          setRefreshError(true);
          haptics.warning();
        },
        onSuccess: (result) => {
          const s = summarizeCycle(result, views.data ?? []);
          if (s.kind === 'ok' && s.updated === 0) return;
          if (s.kind === 'ok') haptics.success();
          else haptics.warning();
          setNotice(s);
        },
      },
    );
  };

  // Refresh once when the app opens; the rate limiter makes this cheap if data is recent.
  const ready = !!services.data;
  const { mutate } = refresh;
  useEffect(() => {
    if (ready) mutate({});
  }, [ready, mutate]);

  // a stable order: problems first, then the user's order (not by usage, so cards don't jump)
  const list = orderViews(views.data ?? []);
  const showFilter = list.length > 0;
  const filtered = searchOverviewViews(
    filterOverviewViews(list, filter, now.getTime()),
    query,
    (provider) => t(provider.name),
  );
  const updatedAt = lastUpdated(list);
  const totalsRecord = subscriptionTotals(list);
  const totals = Object.entries(totalsRecord);
  const converted = convertCurrencyTotals(totalsRecord, currencyDisplay);
  const renewal = nextRenewal(list, now);
  const storageError = services.error || views.error;
  const loading = !storageError && (views.isLoading || services.isLoading) && list.length === 0;
  const empty = list.length === 0 && !loading && !storageError;
  // Codex reset odds are global: under the only Codex card, or once below the summary when
  // several Codex accounts would otherwise repeat them
  const codexCount = list.filter((v) => v.account.providerId === 'codex').length;
  const sharedOdds = codexCount > 1 && resetOdds.enabled;
  const hasSummary = totals.length > 0 || !!renewal;

  return (
    <Screen onRefresh={() => refreshNow('pull')} refreshing={pulling}>
      <ScreenHeader
        title={t('Usage')}
        subtitle={
          updatedAt === undefined
            ? undefined
            : t('Updated {ago}', { ago: formatAgo(updatedAt, now.getTime(), t) })
        }
        action={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.one }}>
            <HeaderButton
              icon={{ ios: 'plus', android: 'add', web: 'add' }}
              label={t('Add account')}
              onPress={() => router.push('/add')}
            />
            <RefreshButton refreshing={refresh.isPending} onPress={() => refreshNow('button')} />
          </View>
        }
      />

      {update.notice ? <UpdateNotice release={update.notice} onDismiss={update.dismiss} /> : null}

      {notice ? <RefreshNotice summary={notice} onClose={closeNotice} /> : null}

      {refreshError ? (
        <Band>
          <ThemedText
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            type="small"
            style={{ color: theme.bad }}
          >
            {t('Refresh could not finish. Please try again.')}
          </ThemedText>
          <Button title={t('Dismiss')} kind="secondary" onPress={() => setRefreshError(false)} />
        </Band>
      ) : null}

      {storageError ? (
        <Band entering={enterFade} exiting={exitFade} layout={layoutShift}>
          <ThemedText
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            type="small"
            style={{ color: theme.bad }}
          >
            {t('Local storage is unavailable. Restart the app.')}
          </ThemedText>
        </Band>
      ) : null}

      {/* compact KPI card: monthly total and next renewal side by side, odds under a hairline */}
      {hasSummary || sharedOdds ? (
        <Band entering={enterFade} layout={layoutShift} style={styles.kpi}>
          {hasSummary ? (
            <View style={styles.kpiColumns}>
              {totals.length > 0 ? (
                <View style={styles.kpiCol}>
                  <ThemedText type="caption" themeColor="textSecondary">
                    {t('Subscriptions per month')}
                  </ThemedText>
                  <ThemedText type="subtitle" numberOfLines={1} style={styles.kpiAmount}>
                    {totals.map(([currency, sum]) => formatAmount(sum, currency)).join(' + ')}
                  </ThemedText>
                  {converted ? (
                    <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                      {t('Approx. {amount}/mo', {
                        amount: formatAmount(converted.amount, converted.currency),
                      })}
                    </ThemedText>
                  ) : null}
                </View>
              ) : null}
              {renewal ? (
                <View style={[styles.kpiCol, styles.kpiRenewal]}>
                  <ThemedText type="caption" themeColor="textSecondary">
                    {t('Next plan end')}
                  </ThemedText>
                  <ThemedText type="smallBold" numberOfLines={1} style={styles.kpiRenewalValue}>
                    {`${renewal.view.meta?.name ?? renewal.view.account.label} · ${formatDate(
                      renewal.at,
                    )}`}
                  </ThemedText>
                </View>
              ) : null}
            </View>
          ) : null}
          {/* one copy of the global odds for all Codex accounts, part of the summary */}
          {sharedOdds ? (
            <View style={hasSummary ? [styles.kpiDivider, { borderTopColor: theme.border }] : null}>
              <ResetChanceLine now={now} heading={t('Codex reset chance')} />
            </View>
          ) : null}
        </Band>
      ) : null}

      {loading ? (
        <Animated.View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t('Loading accounts')}
          accessibilityState={{ busy: true }}
          exiting={exitFade}
          style={styles.list}
        >
          <ThemedText type="small" themeColor="textSecondary">
            {t('Loading accounts')}
          </ThemedText>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.list}
          >
            <AccountCardSkeleton />
            <AccountCardSkeleton />
          </View>
        </Animated.View>
      ) : null}

      {showFilter ? (
        <View style={styles.search}>
          <Field
            label={t('Search accounts')}
            placeholder={t('Account name or provider')}
            value={query}
            onChangeText={setQuery}
            returnKeyType="search"
          />
          <OverviewFilterBar
            views={list}
            value={filter}
            onChange={setFilter}
            nowMs={now.getTime()}
          />
          <View style={styles.searchActions}>
            <ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">
              {t('Showing {shown} of {total} accounts', {
                shown: filtered.length,
                total: list.length,
              })}
            </ThemedText>
            {query.length > 0 ? (
              <Button title={t('Clear search')} kind="secondary" onPress={() => setQuery('')} />
            ) : null}
          </View>
        </View>
      ) : null}

      {list.length > 0 && filtered.length === 0 ? (
        <Band>
          <ThemedText type="small" themeColor="textSecondary">
            {query.trim()
              ? t('No accounts match "{query}" in this view.', {
                  query: query.trim(),
                })
              : t('No accounts in this view.')}
          </ThemedText>
          <Button
            title={t('Show all accounts')}
            kind="secondary"
            onPress={() => {
              setQuery('');
              setFilter('all');
            }}
          />
        </Band>
      ) : null}

      {filtered.length > 0 ? (
        <View style={styles.list}>
          {/* cards rise in one after another, and slide when the risk order changes */}
          {filtered.map((v, i) => (
            <Animated.View
              key={v.account.id}
              entering={enterItem(i)}
              exiting={exitFade}
              layout={layoutShift}
            >
              <AccountCard
                view={v}
                now={now}
                onPress={() => router.push(`/account/${v.account.id}`)}
                footer={
                  codexCount === 1 && v.account.providerId === 'codex' ? (
                    <ResetChanceLine now={now} />
                  ) : undefined
                }
              />
            </Animated.View>
          ))}
        </View>
      ) : null}

      {empty ? (
        <Band
          entering={enterItem(0)}
          style={{ alignItems: 'center', paddingVertical: Spacing.five }}
        >
          <ThemedText type="smallBold">{t('No accounts yet')}</ThemedText>
          <Button title={t('Add your first account')} onPress={() => router.push('/add')} />
        </Band>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  kpi: { gap: Spacing.two, paddingVertical: Spacing.three - Spacing.one },
  kpiColumns: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  kpiCol: { flex: 1, minWidth: 0, gap: Spacing.half },
  kpiRenewal: { alignItems: 'flex-end' },
  kpiAmount: { fontVariant: ['tabular-nums'] },
  kpiRenewalValue: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  kpiDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.two,
  },
  list: { gap: Spacing.two + 4 },
  search: { gap: Spacing.two },
  searchActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
