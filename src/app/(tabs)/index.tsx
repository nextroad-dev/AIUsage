import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Band } from '@/components/section';
import { Screen } from '@/components/screen';
import { ScreenHeader } from '@/components/screen-header';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatAgo, formatAmount, formatDate } from '@/core/format';
import { freshnessSummary } from '@/data/freshness';
import { convertCurrencyTotals, DEFAULT_CURRENCY_DISPLAY } from '@/data/prices';
import { nextRenewal, orderViews, subscriptionTotals } from '@/data/summary';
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
import { subscribeLateRefreshCompletion } from '@/refresh/coordinator';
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
  const noticeRef = useRef<RefreshSummary | undefined>(undefined);
  const showNotice = useCallback((summary?: RefreshSummary) => {
    noticeRef.current = summary;
    setNotice(summary);
  }, []);
  const [refreshError, setRefreshError] = useState(false);
  // only a pull shows the pull spinner; the refresh on open and the header button have their own
  const [pulling, setPulling] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const manualRequest = useRef(0);
  const closeNotice = useCallback(() => showNotice(undefined), [showNotice]);

  // A timeout only stopped waiting; replace that message when the same real work finally settles.
  // AppLifecycle invalidates cached queries separately. This listener never starts another request.
  useEffect(
    () =>
      subscribeLateRefreshCompletion((event) => {
        if (noticeRef.current?.kind !== 'timeout') return;
        if (event.type === 'failed') {
          showNotice(undefined);
          setRefreshError(true);
        } else {
          showNotice(summarizeCycle(event.result, views.data ?? []));
        }
      }),
    [showNotice, views.data],
  );

  // A pull or the refresh button reports what it did: how many accounts updated, or which ones
  // failed and why. The automatic refresh on open stays silent.
  const refreshNow = (source: 'button' | 'pull' | 'retry', accountIds?: string[]) => {
    // The coordinator merges force requests and queues them behind ordinary refreshes.
    const request = ++manualRequest.current;
    const update = (apply: () => void) => {
      if (manualRequest.current === request) apply();
    };
    showNotice(undefined);
    setRefreshError(false);
    setPulling(source === 'pull');
    setManualRefreshing(true);
    const options = { force: true, ...(accountIds ? { accountIds } : {}) };
    refresh.mutate(options, {
      onSettled: () =>
        update(() => {
          setPulling(false);
          setManualRefreshing(false);
        }),
      onError: () =>
        update(() => {
          setRefreshError(true);
          haptics.warning();
        }),
      onSuccess: (result) =>
        update(() => {
          const s = summarizeCycle(result, views.data ?? []);
          if (s.kind === 'ok') haptics.success();
          else if (s.kind !== 'idle') haptics.warning();
          showNotice(s);
        }),
    });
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
  const freshness = freshnessSummary(list, now.getTime());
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
          freshness.total === 0
            ? undefined
            : freshness.lastSuccessAt === undefined
              ? t('No successful updates yet')
              : t('Latest successful update {ago}', {
                  ago: formatAgo(freshness.lastSuccessAt, now.getTime(), t),
                })
        }
        action={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.one }}>
            <HeaderButton
              icon={{ ios: 'plus', android: 'add', web: 'add' }}
              label={t('Add account')}
              onPress={() => router.push('/add')}
            />
            <RefreshButton refreshing={manualRefreshing} onPress={() => refreshNow('button')} />
          </View>
        }
      />

      {freshness.total > 0 ? (
        <ThemedText
          type="caption"
          style={{ color: freshness.needsAttention > 0 ? theme.warn : theme.textSecondary }}
          accessibilityLiveRegion="polite"
        >
          {t('Up to date: {current}/{total} · Need refresh: {n}', {
            current: freshness.current,
            total: freshness.total,
            n: freshness.needsAttention,
          })}
        </ThemedText>
      ) : null}

      {update.notice ? <UpdateNotice release={update.notice} onDismiss={update.dismiss} /> : null}

      {notice ? (
        <RefreshNotice
          summary={notice}
          onClose={closeNotice}
          onRetryFailed={(accountIds) => refreshNow('retry', accountIds)}
          retrying={manualRefreshing}
        />
      ) : null}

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
