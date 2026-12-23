import { act, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import * as hooks from "@/data/hooks";
import { getServices, type Services } from "@/data/services";
import { migrate } from "@/db/migrations";
import { createRepos } from "@/db/repos";
import { runAccountRefreshCycle, runRefreshCycle } from "@/refresh/coordinator";
import { syncBackgroundRegistration } from "@/refresh/background";
import { syncWidget } from "@/widgets/sync";
import { webKitCookies } from "@/authkit/expo-cookies";
import { memoryDriver } from "@/test-utils/sqlite";

jest.mock("@/data/services", () => ({ getServices: jest.fn() }));
jest.mock("@/authkit/expo-cookies", () => ({
  webKitCookies: { clear: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock("@/alerts/expo-notifier", () => ({
  getPermission: async () => "undetermined",
  requestPermission: async () => "granted",
}));
jest.mock("@/refresh/background", () => ({
  syncBackgroundRegistration: jest.fn(async () => "active"),
}));
jest.mock("@/refresh/coordinator", () => ({
  runRefreshCycle: jest.fn(async () => "all-done"),
  runAccountRefreshCycle: jest.fn(async () => "account-done"),
}));
jest.mock("@/widgets/sync", () => ({
  syncWidget: jest.fn().mockResolvedValue(undefined),
}));

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  await repos.accounts.create({
    id: "a",
    providerId: "openrouter",
    label: "Personal",
    authMethod: "apiKey",
    createdAt: 1,
  });
  const services = {
    repos,
    cycleDeps: {
      repos,
      now: () => new Date(),
      notifier: {
        permission: async () => "granted",
        scheduled: async () => [],
        send: async () => undefined,
        cancel: async () => undefined,
      },
    },
    accounts: {
      remove: (id: string) => repos.accounts.remove(id),
      removeAll: async () => {
        for (const a of await repos.accounts.list())
          await repos.accounts.remove(a.id);
      },
    },
  } as unknown as Services;
  jest.mocked(getServices).mockResolvedValue(services);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = await renderHook(
    () => ({
      services: hooks.useServices(),
      views: hooks.useAccountViews(),
      view: hooks.useAccountView("a"),
      currency: hooks.useCurrencyDisplay(),
      actions: hooks.useAccountActions(),
      refresh: hooks.useRefreshAll(),
      one: hooks.useRefreshAccount("a"),
      settings: hooks.useAlertSettings(),
      permission: hooks.useNotificationPermission(),
      background: hooks.useBackgroundState(true),
      unknownBackground: hooks.useBackgroundState(false, false),
      overrides: hooks.useAlertOverrides("a"),
    }),
    { wrapper },
  );
  await waitFor(() =>
    expect(rendered.result.current.settings.loaded).toBe(true),
  );
  return { ...rendered, repos, client, services };
}

describe("data hook contracts", () => {
  beforeEach(() => jest.clearAllMocks());

  it("loads account detail, overview, currency and background registration through queries", async () => {
    const s = await setup();
    await waitFor(() => expect(s.result.current.view.isSuccess).toBe(true));
    expect(s.result.current.view.data?.account.id).toBe("a");
    expect(s.result.current.views.data?.map((v) => v.account.id)).toEqual([
      "a",
    ]);
    expect(s.result.current.currency.data).toEqual({
      displayCurrency: "none",
      usdToCny: 7.2,
    });
    await act(async () => {
      // React Query requires a variables argument even though the mutation accepts no options.
      await s.result.current.refresh.mutateAsync(undefined as never);
      await s.result.current.refresh.mutateAsync({
        force: true,
        accountIds: ["a"],
      });
      await s.result.current.one.mutateAsync();
    });
    expect(runRefreshCycle).toHaveBeenCalledWith(s.services.cycleDeps, {});
    expect(runRefreshCycle).toHaveBeenCalledWith(s.services.cycleDeps, {
      force: true,
      accountIds: ["a"],
    });
    expect(runAccountRefreshCycle).toHaveBeenCalledWith(
      s.services.cycleDeps,
      "a",
      { force: true },
    );
    expect(syncBackgroundRegistration).toHaveBeenCalledWith(true);
  });

  it("persists favorite, name, prices, dates and order changes then clears bulk account state", async () => {
    const s = await setup();
    await act(async () => {
      await s.result.current.actions.setFavorite("a", true);
      await s.result.current.actions.rename("a", "Work");
      await s.result.current.actions.setPrice("a", {
        amount: 20,
        currency: "USD",
      });
      await s.result.current.actions.setManualRenewal(
        "a",
        "2027-01-01T12:00:00Z",
      );
      await s.result.current.actions.reorder(["a"]);
    });
    expect(await s.repos.settings.getJson("favorite:a", false)).toBe(true);
    expect((await s.repos.accounts.get("a"))?.label).toBe("Work");
    expect(await s.repos.settings.getJson("prices", {})).toMatchObject({
      a: { amount: 20 },
    });
    expect(syncWidget).toHaveBeenCalled();
    jest
      .mocked(webKitCookies.clear!)
      .mockRejectedValueOnce(new Error("cookie store unavailable"));
    await act(async () => {
      await s.result.current.actions.removeAll();
    });
    expect(await s.repos.accounts.list()).toEqual([]);
    expect(await s.repos.settings.getJson("prices", {})).toEqual({});
    expect(await s.repos.settings.getJson("manual-renewals", {})).toEqual({});
  });

  it("updates threshold overrides, removes defaults, and distinguishes model and overall meters", async () => {
    const s = await setup();
    const meter = {
      id: "session",
      label: "Session",
      kind: { type: "percent" as const, used: 10 },
      scope: { type: "model" as const, name: "opus" },
    };
    await act(() => {
      s.result.current.overrides.set({ meter, choice: 0.9 });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(1),
    );
    expect(s.result.current.overrides.rules[0]).toMatchObject({
      model: "opus",
      threshold: 0.9,
      enabled: true,
    });
    await act(() => {
      s.result.current.overrides.set({ meter, choice: "default" });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(0),
    );
    const overall = { ...meter, scope: { type: "overall" as const } };
    await act(() => {
      s.result.current.overrides.setThresholdRule({
        meter: overall,
        kind: "spend-over",
        threshold: 20,
      });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(1),
    );
    expect(s.result.current.overrides.rules[0]).toMatchObject({
      threshold: 20,
      kind: "spend-over",
    });
    await act(() => {
      s.result.current.overrides.setThresholdRule({
        meter: overall,
        kind: "spend-over",
        threshold: null,
      });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(0),
    );
    await act(() => {
      s.result.current.overrides.setThresholdRule({
        meter,
        kind: "balance-low",
        threshold: 10,
      });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(1),
    );
    await act(() => {
      s.result.current.overrides.setThresholdRule({
        meter,
        kind: "balance-low",
        threshold: 0,
      });
    });
    await waitFor(() =>
      expect(s.result.current.overrides.rules).toHaveLength(0),
    );
  });

  it("updates background preference and permission without triggering network refreshes", async () => {
    const s = await setup();
    await act(() => {
      s.result.current.settings.update({ backgroundRefresh: false });
    });
    await waitFor(() =>
      expect(s.result.current.settings.settings.backgroundRefresh).toBe(false),
    );
    expect(syncBackgroundRegistration).toHaveBeenCalledWith(false);
    await act(() => {
      s.result.current.permission.request();
    });
    await waitFor(() =>
      expect(s.result.current.permission.state).toBe("granted"),
    );
    expect(runRefreshCycle).not.toHaveBeenCalled();
  });

  it("ticks the observation clock and releases its interval on unmount", async () => {
    jest.useFakeTimers();
    try {
      const clear = jest.spyOn(global, "clearInterval");
      const start = jest.spyOn(global, "setInterval");
      jest.setSystemTime(new Date("2026-10-06T12:00:00Z"));
      const hook = await renderHook(() => ({
        now: hooks.useNow(1000),
        slow: hooks.useNow(),
      }));
      const first = hook.result.current.now.getTime();
      await act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(hook.result.current.now.getTime()).toBe(first + 1000);
      expect(hook.result.current.slow.getTime()).toBe(first);
      await hook.unmount();
      expect(clear).toHaveBeenCalledWith(start.mock.results[0].value);
      clear.mockRestore();
      start.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });
});
