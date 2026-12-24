import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Alert, Share, StyleSheet, TextInput, View } from "react-native";

import {
  createEncryptedBackup,
  inspectEncryptedBackup,
  restoreBackupPayload,
  type BackupInspection,
  type RestoreResult,
} from "@/backup/archive";
import { BackupError, MIN_PASSWORD_LENGTH } from "@/backup/crypto";
import { Screen } from "@/components/screen";
import { Section } from "@/components/section";
import { ThemedText } from "@/components/themed-text";
import { Radius, Spacing } from "@/constants/theme";
import { keys, useServices } from "@/data/hooks";
import type { Services } from "@/data/services";
import { reconcileAlertSchedules } from "@/data/alert-schedules";
import { loadViews } from "@/data/load";
import { useTheme } from "@/hooks/use-theme";
import { useT, type Translator } from "@/i18n";
import { Button, Field, Segmented } from "@/ui/controls";
import { haptics } from "@/ui/haptics";
import { Notice } from "@/ui/notice";
import { ToggleRow } from "@/ui/toggles";
import { syncWidget } from "@/widgets/sync";

type ImportMode = "merge" | "replace";

function backupErrorMessage(
  e: unknown,
  t: Translator,
  fallback: string,
): string {
  if (e instanceof BackupError) {
    switch (e.code) {
      case "weak-password":
        return t("Use a password with at least 10 characters.");
      case "wrong-password":
        return t("Wrong password, or the backup was modified.");
      case "unsupported-version":
        return t("This backup was made by a newer version of AI Usage.");
      case "invalid-format":
        return t("This is not a valid AI Usage backup.");
    }
  }
  return fallback;
}

/**
 * Zero-server encrypted backup and migration: export a config-only or full encrypted backup,
 * then verify and restore it with merge or replace. Everything happens on this device.
 */
export default function BackupSettingsScreen() {
  const t = useT();
  const theme = useTheme();
  const qc = useQueryClient();
  const services = useServices().data;

  const [tab, setTab] = useState<"export" | "restore">("export");
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [exportPassword, setExportPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState<string>();
  const [exportAccountCount, setExportAccountCount] = useState<number>();
  const [exportError, setExportError] = useState<string>();

  const [raw, setRaw] = useState("");
  const [restorePassword, setRestorePassword] = useState("");
  const [mode, setMode] = useState<ImportMode>("merge");
  const [verifying, setVerifying] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [verified, setVerified] = useState<BackupInspection>();
  const [restoreError, setRestoreError] = useState<string>();
  const [restored, setRestored] = useState<RestoreResult>();
  const busy = useRef(false);

  const createBackup = async () => {
    if (!services || exporting) return;
    setExportError(undefined);
    if (exportPassword.length < MIN_PASSWORD_LENGTH) {
      setExportError(t("Use a password with at least 10 characters."));
      haptics.error();
      return;
    }
    if (exportPassword !== confirmPassword) {
      setExportError(t("Passwords do not match."));
      haptics.error();
      return;
    }
    setExporting(true);
    try {
      const result = await createEncryptedBackup(
        { repos: services.repos, credentials: services.credentials },
        { password: exportPassword, includeCredentials },
      );
      setExported(result.content);
      setExportAccountCount(result.summary.accounts);
      haptics.success();
    } catch (e) {
      setExported(undefined);
      setExportAccountCount(undefined);
      setExportError(
        backupErrorMessage(
          e,
          t,
          t("Could not create the backup. Please try again."),
        ),
      );
      haptics.error();
    } finally {
      setExporting(false);
    }
  };

  const shareBackup = async (content: string) => {
    try {
      await Share.share({ message: content, title: "AIUsage-backup.aiusage" });
    } catch {
      // dismissed or sharing unavailable
    }
  };

  const updateRaw = (value: string) => {
    setRaw(value);
    setVerified(undefined);
    setRestoreError(undefined);
    setRestored(undefined);
  };

  const updateRestorePassword = (value: string) => {
    setRestorePassword(value);
    setVerified(undefined);
    setRestoreError(undefined);
    setRestored(undefined);
  };

  const verifyBackup = async () => {
    if (verifying) return;
    setRestoreError(undefined);
    setRestored(undefined);
    const text = raw.trim();
    if (!text || !restorePassword) {
      setVerified(undefined);
      setRestoreError(t("Paste the backup text and enter its password."));
      haptics.error();
      return;
    }
    setVerifying(true);
    try {
      const inspection = await inspectEncryptedBackup(text, restorePassword);
      setVerified(inspection);
      haptics.success();
    } catch (e) {
      setVerified(undefined);
      setRestoreError(
        backupErrorMessage(e, t, t("Could not read the backup.")),
      );
      haptics.error();
    } finally {
      setVerifying(false);
    }
  };

  const applyRestore = async (
    inspection: BackupInspection,
    targetMode: ImportMode,
    services: Services,
  ) => {
    if (busy.current) return;
    busy.current = true;
    setRestoring(true);
    setRestoreError(undefined);
    setRestored(undefined);
    try {
      const result = await restoreBackupPayload(
        {
          repos: services.repos,
          accounts: services.accounts,
          credentials: services.credentials,
        },
        inspection.payload,
        targetMode,
      );
      setRestored(result);
      haptics.success();
    } catch (e) {
      setRestoreError(
        backupErrorMessage(
          e,
          t,
          t("Could not restore the backup. Please try again."),
        ),
      );
      haptics.error();
    } finally {
      // A replace restore can fail after removing some old accounts. Reconcile the state that
      // actually remains even then; optional native cleanup must not mask the restore result.
      await Promise.allSettled([
        reconcileAlertSchedules(services.cycleDeps),
        qc.invalidateQueries({ queryKey: keys.views }),
        qc.invalidateQueries({ queryKey: ["alertSettings"] }),
        qc.invalidateQueries({ queryKey: ["currencyDisplay"] }),
      ]);
      const views = await loadViews(services.repos, new Date()).catch(
        () => undefined,
      );
      if (views) void syncWidget(views, new Date());
      busy.current = false;
      setRestoring(false);
    }
  };

  const restoreBackup = async () => {
    if (!services || restoring || verifying) return;
    setRestoreError(undefined);
    const text = raw.trim();
    if (!text || !restorePassword) {
      setRestoreError(t("Paste the backup text and enter its password."));
      haptics.error();
      return;
    }
    let inspection = verified;
    if (!inspection) {
      setVerifying(true);
      try {
        inspection = await inspectEncryptedBackup(text, restorePassword);
        setVerified(inspection);
      } catch (e) {
        setVerified(undefined);
        setRestoreError(
          backupErrorMessage(e, t, t("Could not read the backup.")),
        );
        haptics.error();
        return;
      } finally {
        setVerifying(false);
      }
    }
    const targetMode = mode;
    const current = inspection;
    if (targetMode === "replace") {
      Alert.alert(
        t("Replace all data?"),
        t(
          "This removes every account and saved setting on this device, then restores the backup.",
        ),
        [
          { text: t("Cancel"), style: "cancel" },
          {
            text: t("Replace and restore"),
            style: "destructive",
            onPress: () => {
              void applyRestore(current, targetMode, services);
            },
          },
        ],
      );
      return;
    }
    await applyRestore(current, targetMode, services);
  };

  return (
    <Screen safeTop={false}>
      <Segmented<"export" | "restore">
        label={t("Backup & restore")}
        options={[
          { value: "export", label: t("Export") },
          { value: "restore", label: t("Restore") },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "export" ? (
        <Section bandStyle={{ gap: Spacing.three }}>
          <ToggleRow
            label={t("Include API keys and tokens")}
            value={includeCredentials}
            onChange={setIncludeCredentials}
          />
          <Field
            label={t("Password")}
            value={exportPassword}
            onChangeText={(v) => {
              setExportPassword(v);
              setExportError(undefined);
            }}
            placeholder={t("At least 10 characters")}
            secureTextEntry
            textContentType="newPassword"
            editable={!exporting}
          />
          <Field
            label={t("Confirm password")}
            value={confirmPassword}
            onChangeText={(v) => {
              setConfirmPassword(v);
              setExportError(undefined);
            }}
            secureTextEntry
            textContentType="newPassword"
            editable={!exporting}
          />
          {exportError ? (
            <ThemedText type="small" style={{ color: theme.bad }}>
              {exportError}
            </ThemedText>
          ) : null}
          <Button
            title={t("Create encrypted backup")}
            onPress={createBackup}
            loading={exporting}
            disabled={!services || !exportPassword || !confirmPassword}
          />
          {exported && exportAccountCount !== undefined ? (
            <View style={{ gap: Spacing.two }}>
              <ThemedText type="small" style={{ color: theme.good }}>
                {t("Backup ready ({n} accounts)", { n: exportAccountCount })}
              </ThemedText>
              <Button
                title={t("Share")}
                kind="secondary"
                onPress={() => shareBackup(exported)}
              />
              <View style={{ gap: Spacing.one }}>
                <ThemedText type="small" themeColor="textSecondary">
                  {t("Encrypted backup")}
                </ThemedText>
                <TextInput
                  accessibilityLabel={t("Encrypted backup")}
                  value={exported}
                  editable={false}
                  multiline
                  selectTextOnFocus
                  style={[
                    styles.preview,
                    {
                      backgroundColor: theme.backgroundSelected,
                      color: theme.text,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}
        </Section>
      ) : (
        <Section bandStyle={{ gap: Spacing.three }}>
          <Field
            label={t("Backup text")}
            value={raw}
            onChangeText={updateRaw}
            placeholder={t("Paste encrypted backup JSON")}
            multiline
            editable={!verifying && !restoring}
          />
          <Field
            label={t("Backup password")}
            value={restorePassword}
            onChangeText={updateRestorePassword}
            secureTextEntry
            textContentType="password"
            editable={!verifying && !restoring}
          />
          <View style={{ gap: Spacing.two }}>
            <ThemedText type="small" themeColor="textSecondary">
              {t("Import mode")}
            </ThemedText>
            <Segmented<ImportMode>
              label={t("Import mode")}
              options={[
                { value: "merge", label: t("Merge") },
                { value: "replace", label: t("Replace all") },
              ]}
              value={mode}
              onChange={(v) => {
                setMode(v);
                setRestoreError(undefined);
              }}
            />
          </View>
          {restoreError ? (
            <ThemedText type="small" style={{ color: theme.bad }}>
              {restoreError}
            </ThemedText>
          ) : null}
          {verified ? (
            <ThemedText type="small" style={{ color: theme.good }}>
              {t("{n} accounts ({k} with credentials)", {
                n: verified.summary.accounts,
                k: verified.summary.withCredentials,
              })}
            </ThemedText>
          ) : null}
          <Button
            title={t("Verify backup")}
            kind={verified ? "secondary" : "primary"}
            onPress={verifyBackup}
            loading={verifying}
            disabled={
              !services ||
              verifying ||
              restoring ||
              !raw.trim() ||
              !restorePassword
            }
          />
          <Button
            title={t("Restore backup")}
            onPress={restoreBackup}
            loading={restoring}
            disabled={
              !services ||
              verifying ||
              restoring ||
              !raw.trim() ||
              !restorePassword
            }
          />
          {restored ? (
            <View style={{ gap: Spacing.two }}>
              <ThemedText type="small" style={{ color: theme.good }}>
                {t("Restored {imported} accounts", {
                  imported: restored.imported,
                })}
              </ThemedText>
              {restored.needsSignIn > 0 ? (
                <Notice color={theme.warn}>
                  {t("{n} accounts need sign-in or key update.", {
                    n: restored.needsSignIn,
                  })}
                </Notice>
              ) : null}
            </View>
          ) : null}
        </Section>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  preview: {
    minHeight: 96,
    maxHeight: 180,
    borderRadius: Radius.control,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    fontSize: 12,
    textAlignVertical: "top",
  },
});
