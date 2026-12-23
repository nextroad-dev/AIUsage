import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { isLoopbackAvailable } from "@/authkit/loopback";
import { Band, Row, Section } from "@/components/section";
import { Screen } from "@/components/screen";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { formatAmount, meterText } from "@/core/format";
import { runSpec } from "@/core/spec-engine";
import type { AuthMethod, Credential, FetchContext } from "@/core/types";
import { keys, useAccountView, useServices } from "@/data/hooks";
import type { Services } from "@/data/services";
import { useTheme } from "@/hooks/use-theme";
import { useT } from "@/i18n";
import {
  CUSTOM_SPEC_ID,
  getCustomSpec,
  parseCustomSpecJson,
  setCustomSpec,
} from "@/providers/custom-spec";
import {
  isConnectableProvider,
  supportsCredential,
  type ProviderMeta,
} from "@/providers/registry";
import { relaySnapshot } from "@/providers/relay";
import {
  inspectProvider,
  InsecureBaseUrlError,
  normalizeBaseUrl,
  RELAY_TYPE_NAMES,
  type RelayInspection,
} from "@/providers/relay/inspect";
import { setRelayMeta } from "@/providers/relay/meta";
import {
  classifyError,
  validateCredential,
  type ValidationResult,
} from "@/providers/service";
import {
  BrowserSignInPanel,
  type BrowserSignInProvider,
} from "@/ui/browser-sign-in";
import { Button, Field, Segmented } from "@/ui/controls";
import { DeviceSignInPanel } from "@/ui/device-sign-in";
import { haptics } from "@/ui/haptics";
import { enterFade, enterItem, exitFade, layoutShift } from "@/ui/motion";
import { Notice } from "@/ui/notice";
import { unlimitedKeyHint } from "@/ui/relay-hints";
import { SpecJsonField } from "@/ui/spec-json-field";
import { ToggleRow } from "@/ui/toggles";

const UNSUPPORTED_MESSAGE =
  "The key was accepted but the response was not recognized. The service may have changed, or this key type has no usage data.";

/** One validation request with the entered key and the about-to-be-saved spec. */
async function checkSpec(
  spec: NonNullable<FetchContext["customSpec"]>,
  key: string,
): Promise<ValidationResult> {
  const cred: Credential = { type: "apiKey", key };
  try {
    const snapshot = await runSpec(spec, "validation", cred, {
      fetch: (...args) => fetch(...args),
      now: () => new Date(),
      customSpec: spec,
    });
    if (snapshot.status.type === "unsupported") {
      return { ok: false, kind: "unsupported", message: UNSUPPORTED_MESSAGE };
    }
    return { ok: true, snapshot };
  } catch (e) {
    const classified = classifyError(e);
    return { ok: false, kind: classified.kind, message: classified.message };
  }
}

type Mode = "browser" | "device" | "key";

/** Replace an account's credential in place, keeping its label, price, alerts and history. */
export default function ReconnectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const accountId = String(id);
  const view = useAccountView(accountId);
  const services = useServices().data;
  const t = useT();

  const v = view.data;
  if (!v) {
    return (
      <Screen safeTop={false}>
        <ThemedText type="small" themeColor="textSecondary">
          {view.isLoading ? t("Loading…") : t("This account no longer exists.")}
        </ThemedText>
      </Screen>
    );
  }
  const meta = v.meta;
  if (v.source !== "auto" || !isConnectableProvider(meta)) {
    return (
      <Screen safeTop={false}>
        <ThemedText type="small" themeColor="textSecondary">
          {t("This account cannot be updated here.")}
        </ThemedText>
      </Screen>
    );
  }

  return (
    <Screen safeTop={false}>
      {v.account.providerId === "relay" ? (
        <RelayReconnectPanel accountId={accountId} services={services} />
      ) : v.account.providerId === "custom-spec" ? (
        <CustomSpecReconnectPanel accountId={accountId} services={services} />
      ) : (
        <ProviderReconnectPanel
          accountId={accountId}
          meta={meta}
          accountAuthMethod={v.account.authMethod}
          accountRegion={v.account.region}
          services={services}
        />
      )}
    </Screen>
  );
}

function ProviderReconnectPanel({
  accountId,
  meta,
  accountAuthMethod,
  accountRegion,
  services,
}: {
  accountId: string;
  meta: ProviderMeta;
  accountAuthMethod: AuthMethod;
  accountRegion?: string;
  services?: Services;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme();
  const t = useT();
  const browserProvider: BrowserSignInProvider | undefined =
    meta.connect === "codexBrowser"
      ? "codex"
      : meta.connect === "openrouterPkce"
        ? "openrouter"
        : meta.connect === "antigravityBrowser"
          ? "antigravity"
          : undefined;
  // Browser sign-in needs the native loopback listener; without it Codex uses a device code and
  // OpenRouter falls back to an API key, matching the add-account screen.
  const [loopback] = useState(isLoopbackAvailable);
  const browserMissing = browserProvider !== undefined && !loopback;
  const browser = browserProvider !== undefined && loopback;
  const deviceFlow: "codexDevice" | "githubDevice" | undefined =
    meta.connect === "codexDevice" ||
    (meta.connect === "codexBrowser" && !loopback)
      ? "codexDevice"
      : meta.connect === "githubDevice"
        ? "githubDevice"
        : undefined;
  const device = deviceFlow !== undefined;
  const keyEntry = meta.auth.includes("apiKey");
  const modes: Mode[] = [
    ...(browser ? (["browser"] as const) : []),
    ...(device ? (["device"] as const) : []),
    ...(keyEntry ? (["key"] as const) : []),
  ];
  const [mode, setMode] = useState<Mode | undefined>(
    accountAuthMethod === "oauthPkce" && browser
      ? "browser"
      : accountAuthMethod === "deviceCode" && device
        ? "device"
        : accountAuthMethod === "apiKey" && keyEntry
          ? "key"
          : modes[0],
  );
  const [region, setRegion] = useState(accountRegion ?? meta.regions?.[0]?.key);
  const [apiKey, setApiKey] = useState("");
  const [clearHistory, setClearHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [saveError, setSaveError] = useState<string>();

  const isToken = meta.id === "copilot";
  const update = async (cred: Credential, authMethod: AuthMethod) => {
    if (
      !services ||
      saving.current ||
      !supportsCredential(meta.id, authMethod, cred)
    )
      return;
    saving.current = true;
    setBusy(true);
    setResult(null);
    setSaveError(undefined);
    try {
      const res = await validateCredential(meta.id, cred, {
        fetch: (...a) => fetch(...a),
        now: () => new Date(),
        region,
      });
      setResult(res);
      if (!res.ok) {
        haptics.error();
        return;
      }
      await services.accounts.updateCredential(accountId, cred, {
        authMethod,
        region,
        clearHistory: mode === "key" && clearHistory,
      });
      await services.repos.snapshots.save({ ...res.snapshot, accountId });
      await services.repos.health.recordSuccess(accountId, Date.now());
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.views }),
        qc.invalidateQueries({ queryKey: keys.view(accountId) }),
      ]);
      haptics.success();
      router.back();
    } catch {
      haptics.error();
      setSaveError(t("Could not update the connection. Please try again."));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const modeLabel: Record<Mode, string> = {
    browser: t("Sign in"),
    device: t("Sign in"),
    key: isToken ? t("Token") : t("API key"),
  };

  return (
    <>
      {browserMissing && (
        <Band entering={enterFade}>
          <ThemedText type="small" themeColor="textSecondary">
            {deviceFlow
              ? t(
                  "Browser sign-in is not in this build, so a sign-in code is used instead. Install the current development build to sign in through the browser.",
                )
              : browserProvider === "antigravity"
                ? t(
                    "Browser sign-in is not in this build. Install the current development build.",
                  )
                : t(
                    "Browser sign-in is not in this build. Use an API key, or install the current development build to sign in through the browser.",
                  )}
          </ThemedText>
        </Band>
      )}
      {modes.length > 1 && (
        <Segmented
          options={modes.map((m) => ({ value: m, label: modeLabel[m] }))}
          value={mode ?? modes[0]}
          onChange={(m) => {
            if (saving.current) return;
            setMode(m);
            setResult(null);
            setSaveError(undefined);
          }}
        />
      )}
      {/* switching sign-in mode cross-fades the panel instead of snapping */}
      <Animated.View key={mode} entering={enterFade} layout={layoutShift}>
        {mode === "browser" && browserProvider && (
          <BrowserSignInPanel
            provider={browserProvider}
            onCredential={(cred) => update(cred, "oauthPkce")}
            busy={busy}
          />
        )}
        {mode === "device" && deviceFlow && (
          <DeviceSignInPanel
            flow={deviceFlow}
            onCredential={(cred) => update(cred, "deviceCode")}
            busy={busy}
          />
        )}
        {mode === "key" && keyEntry && (
          <View style={{ gap: Spacing.three }}>
            {meta.regions && (
              <View style={{ gap: Spacing.two }}>
                <ThemedText type="small" themeColor="textSecondary">
                  {t("Region")}
                </ThemedText>
                <Segmented
                  options={meta.regions.map((r) => ({
                    value: r.key,
                    label: t(r.label),
                  }))}
                  label={t("Region")}
                  value={region ?? meta.regions[0].key}
                  onChange={(r) => {
                    if (!busy) setRegion(r);
                  }}
                />
              </View>
            )}
            <Field
              label={isToken ? t("GitHub token") : t("API key")}
              value={apiKey}
              onChangeText={setApiKey}
              secureTextEntry
              textContentType="password"
              editable={!busy}
              placeholder={isToken ? "github_pat_…" : "sk-…"}
            />
            <ToggleRow
              label={t("Start fresh history")}
              value={clearHistory}
              onChange={setClearHistory}
              disabled={busy}
            />
            <Button
              title={t("Check and update")}
              onPress={() =>
                update({ type: "apiKey", key: apiKey.trim() }, "apiKey")
              }
              loading={busy}
              disabled={!apiKey.trim() || !services}
            />
          </View>
        )}
      </Animated.View>
      {result && !result.ok && (
        <Band entering={enterFade} exiting={exitFade} layout={layoutShift}>
          <ThemedText type="smallBold" style={{ color: theme.bad }}>
            {t("Could not update this connection")}
          </ThemedText>
          <ThemedText type="small">{t(result.message)}</ThemedText>
        </Band>
      )}
      {result?.ok && (
        <Section title={t("Found")}>
          {result.snapshot.meters.map((m, i) => (
            <Animated.View
              key={`${m.id}${m.scope.type === "model" ? m.scope.name : ""}`}
              entering={enterItem(i)}
            >
              <ThemedText type="small">
                {t(m.label)}: {meterText(m, t).primary}{" "}
                {meterText(m, t).secondary}
              </ThemedText>
            </Animated.View>
          ))}
        </Section>
      )}
      {saveError && (
        <Animated.View entering={enterFade} exiting={exitFade}>
          <ThemedText type="small" style={{ color: theme.bad }}>
            {saveError}
          </ThemedText>
        </Animated.View>
      )}
    </>
  );
}

function RelayReconnectPanel({
  accountId,
  services,
}: {
  accountId: string;
  services?: Services;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme();
  const t = useT();
  const [baseUrl, setBaseUrl] = useState("");
  const [prefilled, setPrefilled] = useState(false);
  const edited = useRef(false);
  const [userId, setUserId] = useState("");
  const [showUserId, setShowUserId] = useState(false);
  const editedUser = useRef(false);
  const [apiKey, setApiKey] = useState("");
  const [clearHistory, setClearHistory] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<RelayInspection>();
  const [error, setError] = useState<string>();
  const run = useRef(0);

  useEffect(() => {
    if (!services || prefilled) return;
    let cancelled = false;
    services.accounts.getRelayInfo(accountId).then(
      (info) => {
        if (cancelled) return;
        if (info.baseUrl && !edited.current) setBaseUrl(info.baseUrl);
        if (info.userId && !editedUser.current) {
          setUserId(info.userId);
          setShowUserId(true);
        }
        setPrefilled(true);
      },
      () => {
        if (!cancelled) setPrefilled(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [services, accountId, prefilled]);

  const inputsChanged = () => {
    // a result belongs to the exact address and key it was made for
    run.current++;
    setResult(undefined);
    setError(undefined);
  };

  const detect = async () => {
    let url: string;
    try {
      url = normalizeBaseUrl(baseUrl);
    } catch (e) {
      setError(
        e instanceof InsecureBaseUrlError
          ? t(
              "Use https://. Plain http:// is only allowed for addresses on your own network.",
            )
          : t("Enter a valid address, e.g. https://api.example.com"),
      );
      haptics.error();
      return;
    }
    const id = ++run.current;
    setInspecting(true);
    setError(undefined);
    setResult(undefined);
    try {
      const r = await inspectProvider({
        baseUrl: url,
        apiKey,
        userId: userId.trim() || undefined,
        fetch: (...a) => fetch(...a),
      });
      if (id !== run.current) return;
      setResult(r);
      if (r.key.valid === false) haptics.error();
      else if (r.billing.supported) haptics.success();
    } catch {
      if (id !== run.current) return;
      setError(t("Could not reach this address."));
      haptics.error();
    } finally {
      if (id === run.current) setInspecting(false);
    }
  };

  const canUpdate =
    !!result &&
    result.key.valid !== false &&
    result.billing.supported &&
    !!services;

  const update = async (result: RelayInspection, services: Services) => {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const uid = userId.trim();
      const cred: Credential = {
        type: "apiKey",
        key: apiKey.trim(),
        baseUrl: result.provider.baseUrl,
        adapter: result.adapter,
        ...(uid ? { userId: uid } : {}),
      };
      const snapshot = relaySnapshot(
        accountId,
        result.billing,
        result.adapter,
        new Date(),
      );
      await services.accounts.updateCredential(accountId, cred, {
        authMethod: "apiKey",
        clearHistory,
      });
      await services.repos.snapshots.save({ ...snapshot, accountId });
      await services.repos.health.recordSuccess(accountId, Date.now());
      await setRelayMeta(services.repos, accountId, {
        type: result.adapter,
        version: result.provider.version,
        latencyMs: result.latencyMs,
        checkedAt: Date.now(),
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.views }),
        qc.invalidateQueries({ queryKey: keys.view(accountId) }),
      ]);
      haptics.success();
      router.back();
    } catch {
      setError(t("Could not update the connection. Please try again."));
      haptics.error();
    } finally {
      setSaving(false);
    }
  };

  const b = result?.billing;
  const unit = b?.currency ?? "USD";
  const money = (n?: number) => (n === undefined ? "—" : formatAmount(n, unit));

  return (
    <>
      <Field
        label={t("Site address")}
        value={baseUrl}
        onChangeText={(v) => {
          edited.current = true;
          setBaseUrl(v);
          inputsChanged();
        }}
        placeholder="https://api.example.com"
        keyboardType="url"
        editable={!inspecting && !saving}
      />
      <Field
        label={t("API key")}
        value={apiKey}
        onChangeText={(v) => {
          setApiKey(v);
          inputsChanged();
        }}
        placeholder="sk-…"
        secureTextEntry
        textContentType="password"
        editable={!inspecting && !saving}
      />
      <Row
        title={t("Account-wide balance")}
        onPress={() => {
          haptics.tap();
          setShowUserId((open) => !open);
        }}
      />
      {showUserId ? (
        <Animated.View entering={enterFade} exiting={exitFade}>
          <Field
            label={t("User ID (optional)")}
            value={userId}
            onChangeText={(v) => {
              editedUser.current = true;
              setUserId(v);
              inputsChanged();
            }}
            placeholder={t("For account-wide balance")}
            keyboardType="number-pad"
            editable={!inspecting && !saving}
          />
        </Animated.View>
      ) : null}
      <Button
        title={t("Detect")}
        kind={result ? "secondary" : "primary"}
        onPress={detect}
        loading={inspecting}
        disabled={!baseUrl.trim() || !apiKey.trim() || saving}
      />

      {result ? (
        <Animated.View
          entering={enterFade}
          exiting={exitFade}
          layout={layoutShift}
          style={{ gap: Spacing.three }}
        >
          <Section title={t("Detected")}>
            <Animated.View
              entering={enterItem(0)}
              style={{ gap: Spacing.half }}
            >
              <ThemedText type="subtitle">{result.provider.name}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {[
                  result.provider.type === "unknown"
                    ? t("Unrecognised software")
                    : RELAY_TYPE_NAMES[result.provider.type],
                  result.provider.version,
                  result.provider.baseUrl.replace(/^https?:\/\//, ""),
                  `${result.latencyMs} ms`,
                ]
                  .filter(Boolean)
                  .join("  ")}
              </ThemedText>
            </Animated.View>

            {b?.supported ? (
              <Animated.View
                entering={enterItem(1)}
                style={{ flexDirection: "row", gap: Spacing.four }}
              >
                <View style={{ gap: Spacing.half }}>
                  <ThemedText type="small" themeColor="textSecondary">
                    {t("Remaining")}
                  </ThemedText>
                  <ThemedText type="default">
                    {b.unlimited ? t("Unlimited") : money(b.remaining)}
                  </ThemedText>
                </View>
                <View style={{ gap: Spacing.half }}>
                  <ThemedText type="small" themeColor="textSecondary">
                    {t("Used")}
                  </ThemedText>
                  <ThemedText type="default">{money(b.used)}</ThemedText>
                </View>
                {b.total !== undefined && !b.unlimited ? (
                  <View style={{ gap: Spacing.half }}>
                    <ThemedText type="small" themeColor="textSecondary">
                      {t("Total")}
                    </ThemedText>
                    <ThemedText type="default">{money(b.total)}</ThemedText>
                  </View>
                ) : null}
              </Animated.View>
            ) : (
              <Notice color={theme.warn}>
                {t(
                  "This site does not expose a balance for this key, so it cannot be tracked.",
                )}
              </Notice>
            )}

            {/* an unlimited key has no ceiling to measure against: say how to set one */}
            {b?.supported && b.unlimited ? (
              <Animated.View entering={enterItem(2)}>
                <Notice color={theme.warn}>
                  {unlimitedKeyHint(result.provider.type, t)}
                </Notice>
              </Animated.View>
            ) : null}

            <Animated.View entering={enterItem(2)}>
              <ThemedText
                type="small"
                style={{
                  color:
                    result.key.valid === false
                      ? theme.bad
                      : result.key.valid
                        ? theme.good
                        : theme.textSecondary,
                }}
              >
                {result.key.valid === false
                  ? `⊘ ${t("The key was rejected.")}`
                  : result.key.valid
                    ? `● ${t("Key is valid")}`
                    : `○ ${t("Key could not be checked")}`}
                {result.capabilities.models
                  ? `  ${t("OpenAI compatible")}`
                  : ""}
              </ThemedText>
            </Animated.View>
          </Section>

          {canUpdate ? (
            <>
              <ToggleRow
                label={t("Start fresh history")}
                value={clearHistory}
                onChange={setClearHistory}
                disabled={saving}
              />
              <Button
                title={t("Update")}
                onPress={() => update(result, services)}
                loading={saving}
              />
            </>
          ) : null}
        </Animated.View>
      ) : null}

      {error ? (
        <Animated.View entering={enterFade} exiting={exitFade}>
          <ThemedText type="small" style={{ color: theme.bad }}>
            {error}
          </ThemedText>
        </Animated.View>
      ) : null}
    </>
  );
}

function CustomSpecReconnectPanel({
  accountId,
  services,
}: {
  accountId: string;
  services?: Services;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme();
  const t = useT();
  const [specText, setSpecText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const edited = useRef(false);
  const [apiKey, setApiKey] = useState("");
  const [clearHistory, setClearHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!services || loaded) return;
    let cancelled = false;
    getCustomSpec(services.repos, accountId).then(
      (spec) => {
        if (cancelled) return;
        if (spec && !edited.current) setSpecText(JSON.stringify(spec, null, 2));
        setLoaded(true);
      },
      () => {
        if (!cancelled) setLoaded(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [services, accountId, loaded]);

  const parsed = specText.trim() ? parseCustomSpecJson(specText) : undefined;
  const specError = parsed && !parsed.ok ? parsed.error : undefined;

  const inputsChanged = () => {
    setResult(null);
    setError(undefined);
  };

  const update = async () => {
    if (!services || saving.current) return;
    setResult(null);
    setError(undefined);
    if (!parsed || !parsed.ok) {
      haptics.error();
      return;
    }
    const key = apiKey.trim();
    if (!key) {
      haptics.error();
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      const validation = await checkSpec(parsed.spec, key);
      setResult(validation);
      if (!validation.ok) {
        haptics.error();
        return;
      }
      await services.accounts.updateCredential(
        accountId,
        { type: "apiKey", key },
        { authMethod: "apiKey", clearHistory },
      );
      await setCustomSpec(services.repos, accountId, parsed.spec);
      await services.repos.snapshots.save({
        ...validation.snapshot,
        accountId,
        providerId: CUSTOM_SPEC_ID,
      });
      await services.repos.health.recordSuccess(accountId, Date.now());
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.views }),
        qc.invalidateQueries({ queryKey: keys.view(accountId) }),
      ]);
      haptics.success();
      router.back();
    } catch {
      haptics.error();
      setError(t("Could not update the connection. Please try again."));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Field
        label={t("API key")}
        value={apiKey}
        onChangeText={(v) => {
          setApiKey(v);
          inputsChanged();
        }}
        placeholder="sk-…"
        secureTextEntry
        textContentType="password"
        editable={!busy}
      />
      <SpecJsonField
        label={t("Spec JSON")}
        value={specText}
        onChangeText={(v) => {
          edited.current = true;
          setSpecText(v);
          inputsChanged();
        }}
        error={specError}
        editable={!busy}
      />
      <ToggleRow
        label={t("Start fresh history")}
        value={clearHistory}
        onChange={setClearHistory}
        disabled={busy}
      />
      <Button
        title={t("Check and update")}
        onPress={update}
        loading={busy}
        disabled={!specText.trim() || !apiKey.trim() || !services}
      />
      {result && !result.ok && (
        <Band entering={enterFade} exiting={exitFade} layout={layoutShift}>
          <ThemedText type="smallBold" style={{ color: theme.bad }}>
            {t("Could not update this connection")}
          </ThemedText>
          <ThemedText type="small">{t(result.message)}</ThemedText>
        </Band>
      )}
      {result?.ok && (
        <Section title={t("Found")}>
          {result.snapshot.meters.map((m, i) => (
            <Animated.View
              key={`${m.id}${m.scope.type === "model" ? m.scope.name : ""}`}
              entering={enterItem(i)}
            >
              <ThemedText type="small">
                {t(m.label)}: {meterText(m, t).primary}{" "}
                {meterText(m, t).secondary}
              </ThemedText>
            </Animated.View>
          ))}
        </Section>
      )}
      {error && (
        <Animated.View entering={enterFade} exiting={exitFade}>
          <ThemedText type="small" style={{ color: theme.bad }}>
            {error}
          </ThemedText>
        </Animated.View>
      )}
    </>
  );
}
