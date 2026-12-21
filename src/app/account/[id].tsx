import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Band, Section } from '@/components/section';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatAgo, formatPlan } from '@/core/format';
import { visibleMeters } from '@/core/meter-utils';
import type { Meter } from '@/core/types';
import {
  useAccountActions,
  useAccountView,
  useAlertOverrides,
  useNow,
  useRefreshAccount,
} from '@/data/hooks';
import { deriveStatus, type AccountView } from '@/data/summary';
import { useT } from '@/i18n';
import { useTheme } from '@/hooks/use-theme';
import { isConnectableProvider } from '@/providers/registry';
import { AccountAlertsSection } from '@/ui/account-alerts-section';
import { renewalInfo } from '@/ui/account-card';
import { Button, Field } from '@/ui/controls';
import { haptics } from '@/ui/haptics';
import { MeterRow } from '@/ui/meter-row';
import { unlimitedKeyHint } from '@/ui/relay-hints';
import { RefreshButton } from '@/ui/refresh-button';
import { RefreshNotice } from '@/ui/refresh-notice';
import { summarizeOutcomes, type RefreshSummary } from '@/data/refresh-summary';
import { exitFade } from '@/ui/motion';
import { ProviderIcon } from '@/ui/provider-icon';
import { StatusBadge } from '@/ui/status-badge';
import { CodexResetSection } from '@/ui/codex-reset-section';
import { useRefreshCodexReset } from '@/data/codex-reset/hooks';
import { Notice } from '@/ui/notice';
import { MeterHistory } from '@/ui/meter-history';
import { SubscriptionSection } from '@/ui/subscription-section';

const keyOf = (m: Meter) => `${m.id}:${m.scope.type === 'model' ? m.scope.name : ''}`;

/** One line like the overview; a tap shows the full breakdown (used, remaining, exact reset). */
function ExpandableMeter({ meter, now, view }: { meter: Meter; now: Date; view: AccountView }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? t('Show less') : t('Show details')}
        onPress={() => {
          haptics.tap();
          setOpen(!open);
        }}
      >
        <MeterRow meter={meter} now={now} view={view} compact={!open} />
      </Pressable>
      {open && <MeterHistory meter={meter} accountId={view.account.id} />}
    </>
  );
}

export default function AccountDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const accountId = String(id);
  const router = useRouter();
  const t = useT();
  const theme = useTheme();
  const now = useNow();
  const view = useAccountView(accountId);
  const refresh = useRefreshAccount(accountId);
  const refreshPublic = useRefreshCodexReset();
  const [notice, setNotice] = useState<RefreshSummary>();
  const closeNotice = useCallback(() => setNotice(undefined), []);
  const actions = useAccountActions();
  const { rules, set: setOverride, setThresholdRule } = useAlertOverrides(accountId);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');

  const v = view.data;
  if (!v) {
    return (
      <Screen safeTop={false}>
        <ThemedText type="small" themeColor="textSecondary">
          {view.isLoading ? t('Loading…') : t('This account no longer exists.')}
        </ThemedText>
      </Screen>
    );
  }

  const status = deriveStatus(v);
  const meters = visibleMeters(v.snapshot?.meters ?? []);
  const providerName =
    v.meta?.id === 'relay' ? v.account.label : (v.meta?.name ?? v.account.providerId);
  const canReconnect = v.source === 'auto' && isConnectableProvider(v.meta);
  const signInAgain =
    v.account.authMethod === 'oauthPkce' || v.account.authMethod === 'deviceCode';
  const providerRenewal = v.snapshot?.renewsAt
    ? renewalInfo({ ...v, manualRenewsAt: undefined }, now, t)
    : undefined;
  const manualRenewal =
    !v.snapshot?.renewsAt && v.manualRenewsAt ? renewalInfo(v, now, t) : undefined;

  const confirmRemove = () =>
    Alert.alert(t('Remove this account?'), t('Its credentials and usage history are deleted.'), [
      { text: t('Cancel'), style: 'cancel' },
      {
        text: t('Remove'),
        style: 'destructive',
        onPress: async () => {
          haptics.warning();
          await actions.remove(accountId);
          router.back();
        },
      },
    ]);

  const save = async () => {
    if (name.trim()) {
      await actions.rename(accountId, name.trim());
      haptics.success();
    }
    setRenaming(false);
  };

  // a manual refresh reports its outcome; the pull-to-refresh spinner already shows progress
  const refreshNow = () => {
    setNotice(undefined);
    if (v.account.providerId === 'codex') refreshPublic();
    refresh.mutate(undefined, {
      onSuccess: (outcome) => {
        const s = summarizeOutcomes({ [accountId]: outcome }, [v]);
        if (s.kind === 'ok' && s.updated === 0) return;
        if (s.kind === 'ok') haptics.success();
        else haptics.warning();
        setNotice(s);
      },
    });
  };

  return (
    <Screen
      safeTop={false}
      onRefresh={v.source === 'auto' ? refreshNow : undefined}
      refreshing={refresh.isPending}
    >
      <Stack.Screen
        options={{
          title: t('Details'),
          headerRight:
            v.source === 'auto'
              ? () => <RefreshButton refreshing={refresh.isPending} onPress={refreshNow} />
              : undefined,
        }}
      />

      {notice ? <RefreshNotice summary={notice} onClose={closeNotice} /> : null}

      <Band>
        <View style={{ alignItems: 'flex-start', gap: Spacing.two }}>
          <ProviderIcon providerId={v.account.providerId} label={providerName} size={32} />
          <View style={{ flexShrink: 1 }}>
            <ThemedText type="subtitle">{providerName}</ThemedText>
            {v.account.providerId === 'relay' &&
            v.relayMeta &&
            (v.relayMeta.version || v.relayMeta.latencyMs !== undefined) ? (
              <ThemedText type="small" themeColor="textSecondary">
                {[
                  v.relayMeta.version,
                  v.relayMeta.latencyMs !== undefined ? `${v.relayMeta.latencyMs} ms` : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </ThemedText>
            ) : null}
            {[
              v.account.label !== providerName ? v.account.label : undefined,
              v.snapshot?.plan ? formatPlan(v.snapshot.plan) : v.account.manual?.planName,
            ].filter(Boolean).length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.two }}>
                {[
                  v.account.label !== providerName ? v.account.label : undefined,
                  v.snapshot?.plan ? formatPlan(v.snapshot.plan) : v.account.manual?.planName,
                ]
                  .filter((x): x is string => !!x)
                  .map((part) => (
                    <ThemedText key={part} type="small" themeColor="textSecondary">
                      {part}
                    </ThemedText>
                  ))}
              </View>
            ) : null}
          </View>
        </View>
        <StatusBadge status={status} now={now} />
        {v.source === 'auto' ? (
          status.lastSuccessAt ? (
            <ThemedText type="small" themeColor="textSecondary">
              {t('Updated {ago}', { ago: formatAgo(status.lastSuccessAt, now.getTime(), t) })}
            </ThemedText>
          ) : null
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            {t('Historical account (read-only)')}
          </ThemedText>
        )}
        {status.kind === 'authExpired' ? (
          canReconnect ? (
            <>
              <ThemedText type="small">
                {t(
                  'The credential was rejected. Update the connection to keep your history and settings.',
                )}
              </ThemedText>
              <Button
                title={signInAgain ? t('Sign in again') : t('Update key')}
                onPress={() => router.push(`/reconnect/${accountId}`)}
              />
            </>
          ) : (
            <ThemedText type="small">
              {t('The credential was rejected. Remove and add the account again.')}
            </ThemedText>
          )
        ) : status.message && status.kind !== 'stale' ? (
          <ThemedText type="small" themeColor="textSecondary">
            {t(status.message)}
          </ThemedText>
        ) : null}
      </Band>

      {meters.length > 0 && (
        <Section
          title={t('Meters')}
          footer={
            // a relay key without a ceiling only reports spending: explain how to get the rest
            v.account.providerId === 'relay' &&
            meters.some((m) => m.kind.type === 'amount' && m.kind.limit === undefined)
              ? unlimitedKeyHint(
                  v.relayMeta?.type ?? (v.snapshot?.plan === 'New API' ? 'new-api' : 'unknown'),
                  t,
                )
              : undefined
          }
        >
          {meters.map((m) => (
            <ExpandableMeter key={keyOf(m)} meter={m} now={now} view={v} />
          ))}
        </Section>
      )}

      <SubscriptionSection
        key={`${accountId}:${v.price?.amount ?? ''}:${v.price?.currency ?? ''}:${v.price?.cycle ?? ''}`}
        price={v.price}
        providerRenewal={providerRenewal}
        manualRenewsAt={v.manualRenewsAt}
        onSavePrice={(p) => {
          const same =
            p?.amount === v.price?.amount &&
            p?.currency === v.price?.currency &&
            (p?.cycle ?? 'monthly') === (v.price?.cycle ?? 'monthly');
          if (same) return;
          void actions.setPrice(accountId, p);
        }}
        onSaveManualRenewal={(iso) => {
          if (iso === (v.manualRenewsAt ?? null)) return;
          void actions.setManualRenewal(accountId, iso);
        }}
      />

      {manualRenewal ? (
        <Band>
          {manualRenewal.soon ? (
            <Notice color={theme.warn}>{manualRenewal.text}</Notice>
          ) : (
            <ThemedText type="small">{manualRenewal.text}</ThemedText>
          )}
        </Band>
      ) : null}

      {v.account.providerId === 'codex' ? <CodexResetSection now={now} /> : null}

      {v.source === 'auto' ? (
        <AccountAlertsSection
          accountId={accountId}
          meters={meters}
          rules={rules}
          onSetRatioOverride={setOverride}
          onSetThresholdRule={setThresholdRule}
        />
      ) : null}

      {renaming ? (
        <Band key="rename" exiting={exitFade}>
          <Field
            label={t('Name')}
            value={name}
            onChangeText={setName}
            autoCapitalize="sentences"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={save}
          />
          <Button title={t('Save')} onPress={save} />
          <Button title={t('Cancel')} kind="secondary" onPress={() => setRenaming(false)} />
        </Band>
      ) : (
        <Animated.View key="manage" exiting={exitFade}>
          <Section title={t('Manage')}>
            <Button
              title={v.favorite ? t('Remove from favorites') : t('Add to favorites')}
              kind="secondary"
              onPress={() => void actions.setFavorite(accountId, !v.favorite)}
            />
            <Button
              title={t('Rename')}
              kind="secondary"
              onPress={() => {
                setName(v.account.label);
                setRenaming(true);
              }}
            />
            {v.source === 'auto' ? (
              <Button
                title={v.paused ? t('Resume refresh') : t('Pause refresh')}
                kind="secondary"
                onPress={() => void actions.setPaused(accountId, !v.paused)}
              />
            ) : null}
            {canReconnect ? (
              <Button
                title={t('Update connection')}
                kind="secondary"
                onPress={() => router.push(`/reconnect/${accountId}`)}
              />
            ) : null}
          </Section>
        </Animated.View>
      )}

      {/* the destructive action stands apart from everything else, last on the page */}
      <Section footer={t('Its credentials and usage history are deleted.')}>
        <Button title={t('Remove account')} kind="destructive" onPress={confirmRemove} />
      </Section>
    </Screen>
  );
}
