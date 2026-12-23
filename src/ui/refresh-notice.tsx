import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { safeRefreshMessage, type RefreshSummary } from '@/data/refresh-summary';
import { useTheme } from '@/hooks/use-theme';
import { intlLocale, useT } from '@/i18n';
import { Button } from '@/ui/controls';
import { exitFade, layoutShift, Motion, PressableScale } from '@/ui/motion';
import { Notice } from '@/ui/notice';

const SHOW_OK_MS = 2500;

/**
 * Result of a manual refresh, shown under the page header: a short confirmation when everything
 * updated, or the accounts that failed with their reasons. Only a successful confirmation hides
 * itself; failure/timeout feedback stays available until explicitly dismissed or refreshed again.
 */
export function RefreshNotice({
  summary,
  onClose,
  onRetryFailed,
  retrying = false,
}: {
  summary: RefreshSummary;
  onClose: () => void;
  onRetryFailed?: (accountIds: string[]) => void;
  retrying?: boolean;
}) {
  const router = useRouter();
  const theme = useTheme();
  const t = useT();
  const success = summary.kind === 'ok' && summary.updated > 0;
  const failed = summary.kind === 'partial' || summary.kind === 'timeout';
  const retryIds =
    summary.kind === 'partial'
      ? [
          ...new Set(
            summary.failed.flatMap((f) =>
              f.accountId && f.kind !== 'missing-account' ? [f.accountId] : [],
            ),
          ),
        ]
      : [];

  useEffect(() => {
    if (!success) return;
    const timer = setTimeout(onClose, SHOW_OK_MS);
    return () => clearTimeout(timer);
  }, [summary, success, onClose]);

  const color = failed ? theme.warn : success ? theme.good : theme.textSecondary;
  return (
    <Animated.View
      entering={FadeInDown.duration(Motion.base).easing(Motion.easing)}
      exiting={exitFade}
      layout={layoutShift}
    >
      <View
        style={{
          backgroundColor: theme.backgroundElement,
          borderColor: color,
          borderWidth: 1,
          borderRadius: Radius.control,
          paddingHorizontal: Spacing.three,
          paddingVertical: Spacing.two,
          gap: Spacing.one,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.one }}>
          <View style={{ flex: 1 }} accessibilityLiveRegion="polite">
            {summary.kind === 'ok' && success ? (
              <ThemedText type="small" style={{ color }}>
                {'✓ '}
                {summary.updated === 1
                  ? t('Updated 1 account')
                  : t('Updated {n} accounts', { n: summary.updated })}
              </ThemedText>
            ) : summary.kind === 'timeout' ? (
              <Notice color={color}>
                {t('Refresh took too long. Some accounts may update a little later.')}
              </Notice>
            ) : summary.kind === 'partial' ? (
              <Notice color={color} bold>
                {summary.failed.length === 1
                  ? t('1 account could not be refreshed')
                  : t('{n} accounts could not be refreshed', { n: summary.failed.length })}
              </Notice>
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                {t('No accounts were due for refresh.')}
              </ThemedText>
            )}
          </View>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t('Dismiss')}
            onPress={onClose}
            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <ThemedText type="subtitle" themeColor="textSecondary">
              ×
            </ThemedText>
          </PressableScale>
        </View>
        {summary.kind === 'partial' ? (
          <>
            {summary.updated > 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                {summary.updated === 1
                  ? t('Updated 1 account')
                  : t('Updated {n} accounts', { n: summary.updated })}
              </ThemedText>
            ) : null}
            {summary.failed.map((f, index) => {
              const reason = t(safeRefreshMessage(f.kind, f.message));
              const retryAfter =
                f.retryAfterAt !== undefined && Number.isFinite(new Date(f.retryAfterAt).getTime())
                  ? t('Retry after {time}', {
                      time: new Date(f.retryAfterAt).toLocaleString(intlLocale()),
                    })
                  : undefined;
              const content = (
                <>
                  <ThemedText type="smallBold">{f.name}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {reason}
                  </ThemedText>
                  {retryAfter ? (
                    <ThemedText type="caption" themeColor="textSecondary">
                      {retryAfter}
                    </ThemedText>
                  ) : null}
                </>
              );
              return f.accountId ? (
                <PressableScale
                  key={`${f.accountId}:${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={t('Open {name}', { name: f.name })}
                  accessibilityHint={[reason, retryAfter, t('Show details')]
                    .filter(Boolean)
                    .join('. ')}
                  onPress={() => router.push(`/account/${f.accountId}`)}
                  style={{ gap: Spacing.half, minHeight: 44, paddingVertical: Spacing.one }}
                >
                  {content}
                </PressableScale>
              ) : (
                <View
                  key={`${f.name}:${index}`}
                  style={{ gap: Spacing.half, paddingVertical: Spacing.one }}
                >
                  {content}
                </View>
              );
            })}
            {onRetryFailed && retryIds.length > 0 ? (
              <Button
                title={t('Retry failed accounts only')}
                kind="secondary"
                loading={retrying}
                onPress={() => onRetryFailed(retryIds)}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </Animated.View>
  );
}
