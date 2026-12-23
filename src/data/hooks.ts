import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getPermission, requestPermission } from "@/alerts/expo-notifier";
import { webKitCookies } from "@/authkit/expo-cookies";
import {
  DEFAULT_ALERT_SETTINGS,
  mergeAlertSettings,
  meterKey,
  type OverrideChoice,
  type AlertSettings,
} from "@/alerts/evaluate";
import type { Meter } from "@/core/types";
import { loadView, loadViews } from "@/data/load";
import { reconcileAlertSchedules } from "@/data/alert-schedules";
import {
  clearManualRenewals,
  clearPausedAccounts,
  clearPrices,
  getCurrencyDisplay,
  setAccountPaused,
  setManualRenewal,
  setPrice,
  type Price,
} from "@/data/prices";
import { getServices } from "@/data/services";
import { clearCustomSpecs, deleteCustomSpec } from "@/providers/custom-spec";
import { clearRelayMetas, deleteRelayMeta } from "@/providers/relay/meta";
import { syncBackgroundRegistration } from "@/refresh/background";
import { runAccountRefreshCycle, runRefreshCycle } from "@/refresh/coordinator";
import { syncWidget } from "@/widgets/sync";

export const keys = {
  services: ["services"] as const,
  views: ["views"] as const,
  view: (id: string) => ["views", id] as const,
};

export function useServices() {
  return useQuery({
    queryKey: keys.services,
    queryFn: getServices,
    staleTime: Infinity,
  });
}

export function useAccountViews() {
  const services = useServices().data;
  return useQuery({
    queryKey: keys.views,
    queryFn: () => loadViews(services!.repos, new Date()),
    enabled: !!services,
  });
}

export function useAccountView(id: string) {
  const services = useServices().data;
  return useQuery({
    queryKey: keys.view(id),
    queryFn: () => loadView(services!.repos, id, new Date()),
    enabled: !!services,
  });
}

export function useCurrencyDisplay() {
  const services = useServices().data;
  return useQuery({
    queryKey: ["currencyDisplay"],
    queryFn: () => getCurrencyDisplay(services!.repos),
    enabled: !!services,
  });
}

/** Re-renders every `intervalMs` so countdowns stay current. */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: keys.views })]);
}

/** Pull-to-refresh / "refresh now": forced, all accounts. */
export function useRefreshAll() {
  const services = useServices().data;
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (opts: { force?: boolean; accountIds?: string[] } = {}) =>
      runRefreshCycle(services!.cycleDeps, opts),
    onSettled: invalidate,
  });
}

export function useRefreshAccount(id: string) {
  const services = useServices().data;
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async () =>
      runAccountRefreshCycle(services!.cycleDeps, id, { force: true }),
    onSettled: invalidate,
  });
}

export function useAccountActions() {
  const services = useServices().data;
  const invalidate = useInvalidate();
  const run = async <T>(fn: () => Promise<T>, reschedule = false) => {
    const settle = async () => {
      try {
        await Promise.all([
          invalidate(),
          ...(reschedule ? [reconcileAlertSchedules(services!.cycleDeps)] : []),
        ]);
      } finally {
        // Even a partially failed delete must not leave removed accounts on the widget.
        void loadViews(services!.repos, new Date())
          .then((v) => syncWidget(v, new Date()))
          .catch(() => {});
      }
    };
    let result: T;
    try {
      result = await fn();
    } catch (error) {
      // Bulk removal may have deleted some accounts before throwing. Reconcile actual
      // local state without replacing the original operation error with a cleanup error.
      await settle().catch(() => {});
      throw error;
    }
    await settle();
    return result;
  };
  return {
    setFavorite: (id: string, favorite: boolean) =>
      run(() => services!.repos.settings.setJson(`favorite:${id}`, favorite)),
    rename: (id: string, label: string) =>
      run(() => services!.repos.accounts.rename(id, label), true),
    remove: (id: string) =>
      run(async () => {
        await services!.accounts.remove(id);
        await setPrice(services!.repos, id, null);
        await setManualRenewal(services!.repos, id, null);
        await setAccountPaused(services!.repos, id, false);
        await deleteCustomSpec(services!.repos, id);
        await deleteRelayMeta(services!.repos, id);
      }, true),
    removeAll: () =>
      run(async () => {
        try {
          await services!.accounts.removeAll();
        } finally {
          await clearPrices(services!.repos);
          await clearManualRenewals(services!.repos);
          await clearPausedAccounts(services!.repos);
          await clearCustomSpecs(services!.repos);
          await clearRelayMetas(services!.repos);
          // sessions from in-app web sign-in live in the WebView cookie store, not the keychain
          await webKitCookies.clear?.().catch(() => undefined);
        }
      }, true),
    setPrice: (id: string, price: Price | null) =>
      run(() => setPrice(services!.repos, id, price)),
    setManualRenewal: (id: string, iso: string | null) =>
      run(() => setManualRenewal(services!.repos, id, iso)),
    reorder: (ids: string[]) =>
      run(() => services!.repos.accounts.reorder(ids)),
    setPaused: (id: string, paused: boolean) =>
      run(() => setAccountPaused(services!.repos, id, paused), true),
  };
}

// ---------------- alerts & background ----------------

export function useAlertSettings() {
  const services = useServices().data;
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["alertSettings"],
    queryFn: async () =>
      mergeAlertSettings(
        await services!.repos.settings.getJson("alerts", null),
      ),
    enabled: !!services,
  });
  const update = useMutation({
    scope: { id: "alert-settings" },
    mutationFn: async (patch: Partial<AlertSettings>) => {
      const stored = mergeAlertSettings(
        await services!.repos.settings.getJson("alerts", null),
      );
      const next = mergeAlertSettings({ ...stored, ...patch });
      await services!.repos.settings.setJson("alerts", next);
      await reconcileAlertSchedules(services!.cycleDeps);
      if (patch.backgroundRefresh !== undefined) {
        await syncBackgroundRegistration(next.backgroundRefresh);
      }
      return next;
    },
    onSuccess: (next) => qc.setQueryData(["alertSettings"], next),
  });
  return {
    settings: query.data ?? DEFAULT_ALERT_SETTINGS,
    /** false until the stored settings are read; until then `settings` are only the defaults */
    loaded: query.data !== undefined,
    update: update.mutate,
  };
}

export function useNotificationPermission() {
  const services = useServices().data;
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["notifPermission"],
    queryFn: getPermission,
  });
  const request = useMutation({
    mutationFn: requestPermission,
    onSuccess: async (p) => {
      qc.setQueryData(["notifPermission"], p);
      if (services) await reconcileAlertSchedules(services.cycleDeps);
    },
  });
  return { state: query.data, request: request.mutate };
}

/** Registers or removes the background task to match the setting, once the setting is known. */
export function useBackgroundState(enabled: boolean, known = true) {
  return useQuery({
    queryKey: ["backgroundState", enabled],
    queryFn: () => syncBackgroundRegistration(enabled),
    // acting on the default before the stored value arrives would flip the registration
    enabled: known,
  });
}

export function useAlertOverrides(accountId: string) {
  const services = useServices().data;
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["alertRules", accountId],
    queryFn: () => services!.repos.alerts.rules(accountId),
    enabled: !!services,
  });
  const set = useMutation({
    mutationFn: async (v: { meter: Meter; choice: OverrideChoice }) => {
      const repo = services!.repos.alerts;
      const model =
        v.meter.scope.type === "model" ? v.meter.scope.name : undefined;
      const id = `${accountId}|${meterKey(v.meter)}|override`;
      if (v.choice === "default") return repo.deleteRule(id);
      await repo.upsertRule({
        id,
        accountId,
        meterId: v.meter.id,
        model,
        kind: "usage-over",
        threshold: typeof v.choice === "number" ? v.choice : 1,
        enabled: v.choice !== "off",
      });
    },
    onSuccess: async () => {
      await reconcileAlertSchedules(services!.cycleDeps);
      await qc.invalidateQueries({ queryKey: ["alertRules", accountId] });
    },
  });
  const setThresholdRule = useMutation({
    mutationFn: async (v: {
      meter: Meter;
      kind: "balance-low" | "spend-over";
      threshold: number | null;
    }) => {
      const repo = services!.repos.alerts;
      const model =
        v.meter.scope.type === "model" ? v.meter.scope.name : undefined;
      const id = `${accountId}|${meterKey(v.meter)}|${v.kind}`;
      if (v.threshold === null || !(v.threshold > 0))
        return repo.deleteRule(id);
      await repo.upsertRule({
        id,
        accountId,
        meterId: v.meter.id,
        model,
        kind: v.kind,
        threshold: v.threshold,
        enabled: true,
      });
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["alertRules", accountId] }),
        qc.invalidateQueries({ queryKey: keys.views }),
      ]),
  });
  return {
    rules: query.data ?? [],
    set: set.mutate,
    setThresholdRule: setThresholdRule.mutate,
  };
}
