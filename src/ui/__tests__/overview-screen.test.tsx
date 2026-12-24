import { act, fireEvent, render, screen } from "@testing-library/react-native";

import OverviewScreen from "@/app/(tabs)";
import type { CurrencyDisplayPrefs } from "@/data/prices";
import type { AccountView } from "@/data/summary";
import { setLocale } from "@/i18n";
import { providerById } from "@/providers/registry";
import type { CycleResult, LateRefreshCompletion } from "@/refresh/coordinator";

const mockPush = jest.fn();
const mockMutate = jest.fn();
const mockCompletionListeners = new Set<
  (event: LateRefreshCompletion) => void
>();
let mockViews: { data?: AccountView[]; isLoading: boolean; error?: Error };
let mockServices: { data?: object; isLoading: boolean; error?: Error };
let mockPending = false;
let mockOdds = false;
let mockCurrencyDisplay: CurrencyDisplayPrefs | undefined;
let mockNotice: { version: string; url: string } | undefined;
const mockDismissUpdate = jest.fn();
let mockPull: () => void;
let mockPulling = false;

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/components/screen", () => ({
  Screen: ({
    children,
    onRefresh,
    refreshing,
  }: {
    children: React.ReactNode;
    onRefresh: () => void;
    refreshing: boolean;
  }) => {
    mockPull = onRefresh;
    mockPulling = refreshing;
    return children;
  },
}));
jest.mock("@/data/hooks", () => ({
  useAccountViews: () => mockViews,
  useServices: () => mockServices,
  useCurrencyDisplay: () => ({ data: mockCurrencyDisplay }),
  useNow: () => new Date("2026-10-06T12:00:00Z"),
  useRefreshAll: () => ({ mutate: mockMutate, isPending: mockPending }),
}));
jest.mock("@/data/update-check", () => ({
  useUpdateNotice: () => ({ notice: mockNotice, dismiss: mockDismissUpdate }),
}));
jest.mock("@/data/codex-reset/preferences", () => ({
  useCodexResetPreference: () => ({ enabled: mockOdds }),
}));
jest.mock("@/ui/reset-chance-line", () => ({ ResetChanceLine: () => null }));
jest.mock("@/refresh/coordinator", () => ({
  subscribeLateRefreshCompletion: (
    listener: (event: LateRefreshCompletion) => void,
  ) => {
    mockCompletionListeners.add(listener);
    return () => mockCompletionListeners.delete(listener);
  },
}));
jest.mock("@/ui/account-card", () => {
  const { Text, Pressable } = jest.requireActual("react-native");
  return {
    AccountCard: ({
      view,
      onPress,
    }: {
      view: AccountView;
      onPress: () => void;
    }) => (
      <Pressable onPress={onPress}>
        <Text>{view.account.label}</Text>
      </Pressable>
    ),
  };
});

const view = (
  id: string,
  providerId: string,
  label: string,
  favorite = false,
): AccountView => ({
  account: {
    id,
    providerId,
    label,
    authMethod: "apiKey",
    sortOrder: 0,
    createdAt: 1,
  },
  meta: providerById(providerId),
  snapshot: null,
  health: null,
  source: "auto",
  favorite,
});

function observed(
  v: AccountView,
  fetchedAt = "2026-10-06T12:00:00Z",
): AccountView {
  return {
    ...v,
    snapshot: {
      accountId: v.account.id,
      providerId: v.account.providerId,
      fetchedAt,
      status: { type: "ok" },
      meters: [
        {
          id: "weekly",
          label: "Weekly",
          kind: { type: "percent", used: 42 },
          scope: { type: "overall" },
        },
      ],
    },
  };
}

function cycle(overrides: Partial<CycleResult> = {}): CycleResult {
  return {
    outcomes: {},
    alertsSent: 0,
    pruned: false,
    timedOut: false,
    ...overrides,
  };
}

async function finishManual(result: CycleResult) {
  const options = mockMutate.mock.calls
    .filter((call) => call[0].force)
    .slice(-1)[0]?.[1];
  expect(options).toBeDefined();
  await act(() => {
    options.onSuccess(result);
    options.onSettled();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCompletionListeners.clear();
  mockPending = false;
  mockOdds = false;
  mockNotice = undefined;
  mockCurrencyDisplay = undefined;
  mockServices = { data: {}, isLoading: false };
  mockViews = {
    data: [view("work", "codex", "Work", true), view("home", "relay", "Home")],
    isLoading: false,
  };
});
afterEach(() => setLocale("en"));

it("opens account cards and the add action, and reports a successful pull-to-refresh", async () => {
  mockViews.data = [observed(view("work", "codex", "Work"))];
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByText("Work"));
  expect(mockPush).toHaveBeenLastCalledWith("/account/work");
  await fireEvent.press(screen.getByLabelText("Add account"));
  expect(mockPush).toHaveBeenLastCalledWith("/add");
  await act(() => mockPull());
  await finishManual(
    cycle({ outcomes: { work: { type: "ok", snapshot: {} as never } } }),
  );
  expect(screen.getByText(/Updated 1 account/)).toBeTruthy();
  expect(screen.getByText("Up to date: 1/1 · Need refresh: 0")).toBeTruthy();
});

it("forwards pulls during ordinary work and keeps the latest force request's UI state", async () => {
  mockPending = true;
  await render(<OverviewScreen />);
  mockMutate.mockClear();
  await act(() => mockPull());
  const previous = mockMutate.mock.calls[0][1];
  await act(() => mockPull());
  expect(mockMutate).toHaveBeenCalledTimes(2);
  expect(mockMutate).toHaveBeenLastCalledWith({ force: true }, expect.any(Object));
  expect(mockPulling).toBe(true);
  await act(() => {
    previous.onSuccess(cycle({ outcomes: { old: { type: "ok", snapshot: {} as never } } }));
    previous.onError(new Error("injected stale mutation failure"));
    previous.onSettled();
  });
  expect(mockPulling).toBe(true);
  expect(screen.queryByText(/Updated 1 account/)).toBeNull();
  expect(screen.queryByText("Refresh could not finish. Please try again.")).toBeNull();
  await finishManual(cycle({ outcomes: { work: { type: "ok", snapshot: {} as never } } }));
  expect(mockPulling).toBe(false);
  expect(screen.getByText(/Updated 1 account/)).toBeTruthy();
});

it("allows a force button and failed-subset retry while ordinary refreshes are pending", async () => {
  mockPending = true;
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  expect(mockMutate).toHaveBeenLastCalledWith({ force: true }, expect.any(Object));
  await finishManual(cycle({ outcomes: {
    work: { type: "failed", kind: "network", message: "offline" },
  } }));
  await fireEvent.press(screen.getByRole("button", { name: "Retry failed accounts only" }));
  expect(mockMutate).toHaveBeenLastCalledWith(
    { force: true, accountIds: ["work"] }, expect.any(Object),
  );
});

it("renders shared Codex odds, subscription totals and the next renewal", async () => {
  mockOdds = true;
  mockViews.data = [
    {
      ...view("a", "codex", "Work"),
      price: { amount: 20, currency: "USD", cycle: "monthly" },
      manualRenewsAt: "2026-11-01T00:00:00Z",
    },
    {
      ...view("b", "codex", "Home"),
      price: { amount: 70, currency: "CNY", cycle: "monthly" },
    },
  ];
  const { rerender } = await render(<OverviewScreen />);
  expect(screen.getByText("Subscriptions per month")).toBeTruthy();
  expect(screen.getByText("Next plan end")).toBeTruthy();
  mockViews.data = [view("a", "codex", "Work"), view("b", "codex", "Home")];
  await rerender(<OverviewScreen />);
  expect(screen.queryByText("Subscriptions per month")).toBeNull();
  expect(screen.getByText("Work")).toBeTruthy();
});

it("converts subscription totals using the saved rate without requiring a renewal date", async () => {
  mockCurrencyDisplay = { displayCurrency: "CNY", usdToCny: 7 };
  mockViews.data = [
    {
      ...view("paid", "codex", "Paid"),
      price: { amount: 20, currency: "USD", cycle: "monthly" },
    },
  ];
  await render(<OverviewScreen />);
  expect(screen.getByText("Subscriptions per month")).toBeTruthy();
  expect(screen.getByText("Approx. CN¥140.00/mo")).toBeTruthy();
  expect(screen.queryByText("Next plan end")).toBeNull();
});

it("shows a renewal with the account label when provider metadata and pricing are absent", async () => {
  mockViews.data = [
    {
      ...view("unknown", "missing-provider", "Imported account"),
      manualRenewsAt: "2026-11-01T00:00:00Z",
    },
  ];
  await render(<OverviewScreen />);
  expect(screen.getByText("Next plan end")).toBeTruthy();
  expect(screen.getByText(/Imported account ·/)).toBeTruthy();
  expect(screen.queryByText("Subscriptions per month")).toBeNull();
});

it("shows an update notice and a recoverable empty favorites view", async () => {
  mockNotice = { version: "99.0.0", url: "https://example.com/release" };
  mockViews.data = [view("a", "codex", "Work")];
  await render(<OverviewScreen />);
  expect(screen.getByText(/99.0.0/)).toBeTruthy();
  await fireEvent.press(screen.getByRole("tab", { name: "Favorites" }));
  expect(screen.getByText("No accounts in this view.")).toBeTruthy();
  await fireEvent.press(screen.getByText("Show all accounts"));
  expect(screen.getByText("Work")).toBeTruthy();
});

it("settles a refresh without a loaded account list and updates a timeout after completion", async () => {
  mockViews = { isLoading: false };
  await render(<OverviewScreen />);
  await act(() => mockPull());
  await finishManual(cycle({ timedOut: true }));
  await act(() => {
    for (const listener of mockCompletionListeners)
      listener({ type: "completed", result: cycle() } as LateRefreshCompletion);
  });
  expect(screen.queryByText("Still refreshing")).toBeNull();
  await act(() => mockPull());
  await finishManual(
    cycle({ outcomes: { a: { type: "ok", snapshot: {} as never } } }),
  );
  expect(screen.getByText(/Updated 1 account/)).toBeTruthy();
});

it("combines local account/provider alias search with filters; clear preserves the filter and reset recovers all", async () => {
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("tab", { name: "Favorites" }));
  await fireEvent.changeText(
    screen.getByLabelText("Search accounts"),
    "  OPENAI  ",
  );
  expect(screen.getByText("Work")).toBeTruthy();
  expect(screen.queryByText("Home")).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Search accounts"), "home");
  expect(
    screen.getByText('No accounts match "home" in this view.'),
  ).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
  expect(
    screen.getByRole("tab", { name: "Favorites", selected: true }),
  ).toBeTruthy();
  expect(screen.getByText("Work")).toBeTruthy();
  expect(screen.queryByText("Home")).toBeNull();
  await fireEvent.changeText(
    screen.getByLabelText("Search accounts"),
    "nothing",
  );
  await fireEvent.press(
    screen.getByRole("button", { name: "Show all accounts" }),
  );
  expect(screen.getByText("Work")).toBeTruthy();
  expect(screen.getByText("Home")).toBeTruthy();
  expect(screen.getByLabelText("Search accounts").props.value).toBe("");
});

it("separates loading, first-run empty and storage error states", async () => {
  mockViews = { isLoading: true };
  const { rerender } = await render(<OverviewScreen />);
  expect(
    screen.getByRole("progressbar", { name: "Loading accounts", busy: true }),
  ).toBeTruthy();
  expect(screen.queryByText("No accounts yet")).toBeNull();
  mockViews = { data: [], isLoading: false };
  await rerender(<OverviewScreen />);
  expect(screen.getByText("No accounts yet")).toBeTruthy();
  await fireEvent.press(
    screen.getByRole("button", { name: "Add your first account" }),
  );
  expect(mockPush).toHaveBeenCalledWith("/add");
  mockViews = { isLoading: false, error: new Error("secret internal failure") };
  await rerender(<OverviewScreen />);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(
    screen.getByText("Local storage is unavailable. Restart the app."),
  ).toBeTruthy();
  expect(screen.queryByText("No accounts yet")).toBeNull();
  expect(screen.queryByText("secret internal failure")).toBeNull();
});

it("keeps cached cards on storage error and makes unexpected manual refresh errors safely dismissible", async () => {
  mockViews.error = new Error("secret");
  await render(<OverviewScreen />);
  expect(screen.getByText("Work")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  const options = mockMutate.mock.calls.find((call) => call[0].force)?.[1];
  expect(options).toBeDefined();
  await act(() => {
    options.onError(new Error("secret"));
    options.onSettled();
  });
  expect(
    screen.getByText("Refresh could not finish. Please try again."),
  ).toBeTruthy();
  expect(screen.queryByText("secret")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Dismiss" }));
  expect(
    screen.queryByText("Refresh could not finish. Please try again."),
  ).toBeNull();
});

it("renders translated search, counts and no-result recovery in Chinese", async () => {
  setLocale("zh");
  await render(<OverviewScreen />);
  await fireEvent.changeText(screen.getByLabelText("搜索账号"), "不存在");
  expect(screen.getByText("显示 0 / 2 个账号")).toBeTruthy();
  expect(screen.getByText("此视图中没有与“不存在”匹配的账号。")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "显示全部账号" }));
  expect(screen.getByText("Work")).toBeTruthy();
});

it("shows recent success separately from the number of stale/missing accounts, excluding paused and historical ones", async () => {
  mockViews.data = [
    observed(view("fresh", "codex", "Fresh")),
    observed(view("old", "codex", "Old"), "2026-10-06T05:00:00Z"),
    view("new", "relay", "New"),
    { ...observed(view("paused", "relay", "Paused")), paused: true },
    { ...observed(view("legacy", "relay", "Legacy")), source: "legacy" },
  ];
  await render(<OverviewScreen />);
  expect(screen.getByText("Latest successful update just now")).toBeTruthy();
  expect(screen.getByText("Up to date: 1/3 · Need refresh: 2")).toBeTruthy();
});

it("does not count newer health timestamps or failed first requests as current", async () => {
  mockViews.data = [
    {
      ...observed(view("old", "codex", "Old"), "2026-10-06T10:00:00Z"),
      health: {
        accountId: "old",
        failures: 1,
        statusType: "authExpired",
        lastSuccessAt: Date.parse("2026-10-06T12:00:00Z"),
      },
    },
    {
      ...view("new", "relay", "New"),
      health: { accountId: "new", failures: 1, statusType: "error" },
    },
  ];
  await render(<OverviewScreen />);
  expect(screen.getByText("Latest successful update 2h ago")).toBeTruthy();
  expect(screen.getByText("Up to date: 0/2 · Need refresh: 2")).toBeTruthy();
});

it("distinguishes no successful readings from an entirely paused/read-only collection", async () => {
  const { rerender } = await render(<OverviewScreen />);
  expect(screen.getByText("No successful updates yet")).toBeTruthy();
  expect(screen.getByText("Up to date: 0/2 · Need refresh: 2")).toBeTruthy();
  mockViews.data = [
    { ...view("paused", "relay", "Paused"), paused: true },
    { ...view("legacy", "relay", "Legacy"), source: "legacy" },
  ];
  await rerender(<OverviewScreen />);
  expect(screen.queryByText("No successful updates yet")).toBeNull();
  expect(screen.queryByText(/Up to date:/)).toBeNull();
});

it("keeps same-provider aliases in failed rows, navigates them and retries only the failed IDs", async () => {
  mockViews.data = [
    view("work", "codex", "Work"),
    view("home", "codex", "Home"),
    view("good", "relay", "Good"),
  ];
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  await finishManual(
    cycle({
      outcomes: {
        work: {
          type: "failed",
          kind: "network",
          message: "The request timed out.",
        },
        home: { type: "failed", kind: "invalid-credential", message: "secret" },
        good: { type: "ok", snapshot: {} as never },
      },
    }),
  );
  expect(screen.getByText("ChatGPT / Codex · Work")).toBeTruthy();
  expect(screen.getByText("ChatGPT / Codex · Home")).toBeTruthy();
  await fireEvent.press(
    screen.getByRole("button", { name: "Open ChatGPT / Codex · Home" }),
  );
  expect(mockPush).toHaveBeenCalledWith("/account/home");
  expect(screen.getByText("2 accounts could not be refreshed")).toBeTruthy();
  await fireEvent.press(
    screen.getByRole("button", { name: "Retry failed accounts only" }),
  );
  expect(mockMutate).toHaveBeenLastCalledWith(
    { force: true, accountIds: ["work", "home"] },
    expect.any(Object),
  );
  await finishManual(
    cycle({
      outcomes: {
        work: { type: "skipped", reason: "rate-limited" },
        home: { type: "failed", kind: "network", message: "secret" },
      },
    }),
  );
  expect(
    screen.getByText("Refresh was skipped. Please wait before retrying."),
  ).toBeTruthy();
  expect(screen.queryByText("secret")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("2 accounts could not be refreshed")).toBeNull();
});

it("shows a neutral result for a manual refresh with no eligible accounts", async () => {
  mockViews.data = [];
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  await finishManual(cycle());
  expect(screen.getByText("No accounts were due for refresh.")).toBeTruthy();
  expect(screen.queryByText(/Updated 0/)).toBeNull();
});

it("replaces a timeout with the real final result without starting another refresh", async () => {
  const { unmount } = await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  await finishManual(cycle({ timedOut: true }));
  expect(
    screen.getByText(
      "Refresh took too long. Some accounts may update a little later.",
    ),
  ).toBeTruthy();
  const calls = mockMutate.mock.calls.length;
  await act(() => {
    for (const listener of mockCompletionListeners)
      listener({
        type: "completed",
        result: cycle({
          outcomes: {
            work: { type: "ok", snapshot: {} as never },
            home: {
              type: "failed",
              kind: "network",
              message: "The request timed out.",
            },
          },
        }),
      });
  });
  expect(
    screen.queryByText(
      "Refresh took too long. Some accounts may update a little later.",
    ),
  ).toBeNull();
  expect(screen.getByText("1 account could not be refreshed")).toBeTruthy();
  expect(screen.getByText(/Updated 1 account/)).toBeTruthy();
  expect(mockMutate).toHaveBeenCalledTimes(calls);
  await unmount();
  expect(mockCompletionListeners.size).toBe(0);
});

it("turns a late infrastructure failure into the existing safe error notice", async () => {
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  await finishManual(cycle({ timedOut: true }));
  const calls = mockMutate.mock.calls.length;
  await act(() => {
    for (const listener of mockCompletionListeners)
      listener({ type: "failed" });
  });
  expect(
    screen.getByText("Refresh could not finish. Please try again."),
  ).toBeTruthy();
  expect(
    screen.queryByText(
      "Refresh took too long. Some accounts may update a little later.",
    ),
  ).toBeNull();
  expect(mockMutate).toHaveBeenCalledTimes(calls);
});

it("does not resurrect dismissed timeouts or report unrelated late completions", async () => {
  await render(<OverviewScreen />);
  await act(() => {
    for (const listener of mockCompletionListeners)
      listener({ type: "failed" });
  });
  expect(
    screen.queryByText("Refresh could not finish. Please try again."),
  ).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  await finishManual(cycle({ timedOut: true }));
  await fireEvent.press(screen.getByRole("button", { name: "Dismiss" }));
  await act(() => {
    for (const listener of mockCompletionListeners)
      listener({
        type: "completed",
        result: cycle({
          outcomes: { work: { type: "ok", snapshot: {} as never } },
        }),
      });
  });
  expect(screen.queryByText(/Updated 1 account/)).toBeNull();
  expect(
    screen.queryByText(
      "Refresh took too long. Some accounts may update a little later.",
    ),
  ).toBeNull();
});
