import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import Animated from "react-native-reanimated";

import { Band, Row, Section } from "@/components/section";
import { Screen } from "@/components/screen";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { formatAgo, formatPlan } from "@/core/format";
import { visibleMeters } from "@/core/meter-utils";
import type { Meter } from "@/core/types";
import {
  useAccountActions,
  useAccountView,
  useAlertOverrides,
  useNow,
  useRefreshAccount,
  useServices,
} from "@/data/hooks";
import { deriveStatus, type AccountView } from "@/data/summary";
import { useT } from "@/i18n";
import { useTheme } from "@/hooks/use-theme";
import { isConnectableProvider } from "@/providers/registry";
import { AccountAlertsSection } from "@/ui/account-alerts-section";
import { renewalInfo } from "@/ui/account-card";
import { Button, Field, Segmented } from "@/ui/controls";
import { haptics } from "@/ui/haptics";
import { MeterRow } from "@/ui/meter-row";
import { unlimitedKeyHint } from "@/ui/relay-hints";
import { RefreshButton } from "@/ui/refresh-button";
import { RefreshNotice } from "@/ui/refresh-notice";
import { summarizeOutcomes, type RefreshSummary } from "@/data/refresh-summary";
import { exitFade } from "@/ui/motion";
import { ProviderIcon } from "@/ui/provider-icon";
import { StatusBadge } from "@/ui/status-badge";
import { CodexResetSection } from "@/ui/codex-reset-section";
import { useRefreshCodexReset } from "@/data/codex-reset/hooks";
import { Notice } from "@/ui/notice";
import { MeterHistory } from "@/ui/meter-history";
import { SubscriptionSection } from "@/ui/subscription-section";

const keyOf = (m: Meter) =>
  `${m.id}:${m.scope.type === "model" ? m.scope.name : ""}`;

/** One line like the overview; a tap shows the full breakdown (used, remaining, exact reset). */
function ExpandableMeter({
  meter,
  now,
  view,
}: {
  meter: Meter;
  now: Date;
  view: AccountView;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? t("Show less") : t("Show details")}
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
  const services = useServices();
  const view = useAccountView(accountId);
  const refresh = useRefreshAccount(accountId);
  const refreshPublic = useRefreshCodexReset();
  const [notice, setNotice] = useState<RefreshSummary>();
  const [refreshError, setRefreshError] = useState(false);
  const closeNotice = useCallback(() => setNotice(undefined), []);
  const actions = useAccountActions();
  const {
    rules,
    set: setOverride,
    setThresholdRule,
  } = useAlertOverrides(accountId);
  const [tab, setTab] = useState<"usage" | "settings">("usage");
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");

  const v = view.data;
  if (!v) {
    return (
      <Screen safeTop={false}>
        <ThemedText type="small" themeColor="textSecondary">
          {services.error || view.error
            ? t("Local storage is unavailable. Restart the app.")
            : services.isLoading || view.isLoading
              ? t("Loading…")
              : t("This account no longer exists.")}
        </ThemedText>
      </Screen>
    );
  }

  const status = deriveStatus(v);
  const meters = visibleMeters(v.snapshot?.meters ?? []);
  const providerName =
    v.meta?.id === "relay"
      ? v.account.label
      : (v.meta?.name ?? v.account.providerId);
  const canReconnect = v.source === "auto" && isConnectableProvider(v.meta);
  const signInAgain =
    v.account.authMethod === "oauthPkce" ||
    v.account.authMethod === "deviceCode";
  const providerRenewal = v.snapshot?.renewsAt
    ? renewalInfo({ ...v, manualRenewsAt: undefined }, now, t)
    : undefined;
  const manualRenewal =
    !v.snapshot?.renewsAt && v.manualRenewsAt
      ? renewalInfo(v, now, t)
      : undefined;
  const plan = v.snapshot?.plan
    ? formatPlan(v.snapshot.plan)
    : v.account.manual?.planName;
  const caption = [
    v.account.label !== providerName ? v.account.label : undefined,
    plan,
  ]
    .filter((x): x is string => !!x)
    .join(" · ");
  const relayMetaText =
    v.account.providerId === "relay" &&
    v.relayMeta &&
    (v.relayMeta.version || v.relayMeta.latencyMs !== undefined)
      ? [
          v.relayMeta.version,
          v.relayMeta.latencyMs !== undefined
            ? `${v.relayMeta.latencyMs} ms`
            : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const updatedText =
    v.source === "auto"
      ? status.lastSuccessAt
        ? t("Updated {ago}", {
            ago: formatAgo(status.lastSuccessAt, now.getTime(), t),
          })
        : undefined
      : t("Historical account (read-only)");
  const metaLine = [updatedText, relayMetaText].filter(Boolean).join(" · ");

  const confirmRemove = () =>
    Alert.alert(
      t("Remove this account?"),
      t("Its credentials and usage history are deleted."),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Remove"),
          style: "destructive",
          onPress: async () => {
            haptics.warning();
            await actions.remove(accountId);
            router.back();
          },
        },
      ],
    );

  const save = async () => {
    if (name.trim()) {
      await actions.rename(accountId, name.trim());
      haptics.success();
    }
    setRenaming(false);
  };

  // a manual refresh reports its outcome; the pull-to-refresh spinner already shows progress
  const refreshNow = () => {
    if (refresh.isPending) return;
    setNotice(undefined);
    setRefreshError(false);
    if (v.account.providerId === "codex") refreshPublic();
    refresh.mutate(undefined, {
      onSuccess: (outcome) => {
        const s = summarizeOutcomes({ [accountId]: outcome }, [v]);
        if (s.kind === "ok") haptics.success();
        else haptics.warning();
        setNotice(s);
      },
      onError: () => {
        haptics.warning();
        setRefreshError(true);
      },
    });
  };

  return (
    <Screen
      safeTop={false}
      onRefresh={v.source === "auto" ? refreshNow : undefined}
      refreshing={refresh.isPending}
    >
      <Stack.Screen
        options={{
          title: t("Details"),
          headerRight:
            v.source === "auto"
              ? () => (
                  <RefreshButton
                    refreshing={refresh.isPending}
                    onPress={refreshNow}
                  />
                )
              : undefined,
        }}
      />

      {notice ? <RefreshNotice summary={notice} onClose={closeNotice} /> : null}

      {refreshError ? (
        <Band>
          <View accessibilityLiveRegion="polite">
            <Notice color={theme.warn}>
              {t("Refresh could not finish. Please try again.")}
            </Notice>
          </View>
          <Button
            title={t("Dismiss")}
            kind="secondary"
            onPress={() => setRefreshError(false)}
          />
        </Band>
      ) : null}

      <Band>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: Spacing.two,
          }}
        >
          <ProviderIcon
            providerId={v.account.providerId}
            label={providerName}
            size={36}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <ThemedText type="subtitle" numberOfLines={1}>
              {providerName}
            </ThemedText>
            {caption ? (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                numberOfLines={1}
              >
                {caption}
              </ThemedText>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              v.favorite ? t("Remove from favorites") : t("Add to favorites")
            }
            accessibilityState={{ selected: !!v.favorite }}
            hitSlop={10}
            onPress={() => {
              haptics.tap();
              void actions.setFavorite(accountId, !v.favorite);
            }}
            style={{
              width: 44,
              height: 44,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ThemedText
              type="subtitle"
              style={{ color: v.favorite ? theme.warn : theme.textSecondary }}
            >
              {v.favorite ? "★" : "☆"}
            </ThemedText>
          </Pressable>
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: Spacing.two,
          }}
        >
          <StatusBadge status={status} now={now} />
          {metaLine ? (
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={{ flexShrink: 1 }}
            >
              {metaLine}
            </ThemedText>
          ) : null}
        </View>
        {status.kind === "authExpired" ? (
          canReconnect ? (
            <Button
              title={signInAgain ? t("Sign in again") : t("Update key")}
              onPress={() => router.push(`/reconnect/${accountId}`)}
            />
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              {t(
                "The credential was rejected. Remove and add the account again.",
              )}
            </ThemedText>
          )
        ) : status.message && status.kind !== "stale" ? (
          <ThemedText type="small" themeColor="textSecondary">
            {t(status.message)}
          </ThemedText>
        ) : null}
      </Band>

      <Segmented<"usage" | "settings">
        options={[
          { value: "usage", label: t("Usage") },
          { value: "settings", label: t("Settings") },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "usage" ? (
        <>
          {meters.length > 0 && (
            <Section title={t("Meters")}>
              {meters.map((m) => (
                <ExpandableMeter key={keyOf(m)} meter={m} now={now} view={v} />
              ))}
              {/* a relay key without a ceiling only reports spending: explain how to get the rest */}
              {v.account.providerId === "relay" &&
              meters.some(
                (m) => m.kind.type === "amount" && m.kind.limit === undefined,
              ) ? (
                <Notice color={theme.warn}>
                  {unlimitedKeyHint(
                    v.relayMeta?.type ??
                      (v.snapshot?.plan === "New API" ? "new-api" : "unknown"),
                    t,
                  )}
                </Notice>
              ) : null}
            </Section>
          )}

          {v.account.providerId === "codex" ? (
            <CodexResetSection now={now} />
          ) : null}
        </>
      ) : (
        <>
          <SubscriptionSection
            key={`${accountId}:${v.price?.amount ?? ""}:${v.price?.currency ?? ""}:${v.price?.cycle ?? ""}`}
            price={v.price}
            providerRenewal={providerRenewal}
            manualRenewsAt={v.manualRenewsAt}
            onSavePrice={(p) => {
              const same =
                p?.amount === v.price?.amount &&
                p?.currency === v.price?.currency &&
                (p?.cycle ?? "monthly") === (v.price?.cycle ?? "monthly");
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

          {v.source === "auto" ? (
            <AccountAlertsSection
              accountId={accountId}
              meters={meters}
              rules={rules}
              onSetRatioOverride={setOverride}
              onSetThresholdRule={setThresholdRule}
            />
          ) : null}

          <Section title={t("Manage")}>
            {renaming ? (
              <Animated.View
                key="rename"
                exiting={exitFade}
                style={{ gap: Spacing.two }}
              >
                <Field
                  label={t("Name")}
                  value={name}
                  onChangeText={setName}
                  autoCapitalize="sentences"
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={save}
                />
                <Button title={t("Save")} onPress={save} />
                <Button
                  title={t("Cancel")}
                  kind="secondary"
                  onPress={() => setRenaming(false)}
                />
              </Animated.View>
            ) : (
              <>
                <Row
                  title={t("Rename")}
                  onPress={() => {
                    setName(v.account.label);
                    setRenaming(true);
                  }}
                />
                {canReconnect ? (
                  <Row
                    title={t("Update connection")}
                    onPress={() => router.push(`/reconnect/${accountId}`)}
                  />
                ) : null}
                {v.source === "auto" ? (
                  <Row
                    title={v.paused ? t("Resume refresh") : t("Pause refresh")}
                    onPress={() => void actions.setPaused(accountId, !v.paused)}
                  />
                ) : null}
              </>
            )}
          </Section>

          {/* the destructive action stands apart from everything else, last on the page */}
          <Section>
            <Button
              title={t("Remove account")}
              kind="destructive"
              onPress={confirmRemove}
            />
          </Section>
        </>
      )}
    </Screen>
  );
}
