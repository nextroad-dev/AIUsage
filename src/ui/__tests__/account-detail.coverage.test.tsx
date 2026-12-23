import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

import AccountDetailScreen from "@/app/account/[id]";
import type { AccountView } from "@/data/summary";
import type { Meter } from "@/core/types";
import { providerById } from "@/providers/registry";

const mockActions = {
  remove: jest.fn(),
  rename: jest.fn(),
  setFavorite: jest.fn(),
  setPrice: jest.fn(),
  setManualRenewal: jest.fn(),
  setPaused: jest.fn(),
};
const mockPush = jest.fn();
const mockBack = jest.fn();
const mockRefresh = jest.fn();
const mockPublic = jest.fn();
let mockView: AccountView;
let mockSubscription: {
  onSavePrice: (p: AccountView["price"]) => void;
  onSaveManualRenewal: (iso: string | null) => void;
};
jest.mock("expo-router", () => {
  const { View } = jest.requireActual("react-native");
  return {
    Stack: {
      Screen: ({
        options,
      }: {
        options: { headerRight?: () => React.ReactNode };
      }) => <View>{options.headerRight?.()}</View>,
    },
    useLocalSearchParams: () => ({ id: "account" }),
    useRouter: () => ({ push: mockPush, back: mockBack }),
  };
});
jest.mock("@/components/screen", () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/hooks/use-theme", () => ({
  useTheme: () => jest.requireActual("@/constants/theme").Colors.light,
}));
jest.mock("@/data/hooks", () => ({
  useServices: () => ({ data: {} }),
  useAccountView: () => ({ data: mockView }),
  useRefreshAccount: () => ({ mutate: mockRefresh, isPending: false }),
  useAccountActions: () => mockActions,
  useAlertOverrides: () => ({
    rules: [],
    set: jest.fn(),
    setThresholdRule: jest.fn(),
  }),
  useNow: () => new Date("2026-10-06T12:00:00Z"),
}));
jest.mock("@/data/codex-reset/hooks", () => ({
  useRefreshCodexReset: () => mockPublic,
}));
jest.mock("@/ui/meter-history", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    MeterHistory: ({ meter }: { meter: Meter }) => (
      <Text>{`History ${meter.id}`}</Text>
    ),
  };
});
jest.mock("@/ui/meter-row", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    MeterRow: ({ meter, compact }: { meter: Meter; compact: boolean }) => (
      <Text>{`${meter.label} ${compact ? "compact" : "expanded"}`}</Text>
    ),
  };
});
jest.mock("@/ui/codex-reset-section", () => {
  const { Text } = jest.requireActual("react-native");
  return { CodexResetSection: () => <Text>Reset forecast</Text> };
});
jest.mock("@/ui/account-alerts-section", () => {
  const { Text } = jest.requireActual("react-native");
  return { AccountAlertsSection: () => <Text>Account alert controls</Text> };
});
jest.mock("@/ui/subscription-section", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    SubscriptionSection: (props: typeof mockSubscription) => {
      mockSubscription = props;
      return <Text>Subscription controls</Text>;
    },
  };
});
jest.mock("@/ui/account-card", () => ({
  renewalInfo: (v: AccountView) => {
    const iso = v.snapshot?.renewsAt ?? v.manualRenewsAt;
    return iso
      ? { text: `Renews ${iso}`, soon: iso.startsWith("2026-10-07") }
      : undefined;
  },
}));
function view(provider = "codex"): AccountView {
  return {
    account: {
      id: "account",
      providerId: provider,
      label: "Personal",
      authMethod: "oauthPkce",
      sortOrder: 0,
      createdAt: 1,
    },
    meta: providerById(provider),
    snapshot: {
      accountId: "account",
      providerId: provider,
      fetchedAt: "2026-10-06T12:00:00Z",
      status: { type: "ok" },
      meters: [
        {
          id: "model",
          label: "Model quota",
          kind: { type: "percent", used: 0.5 },
          scope: { type: "model", name: "A" },
        },
      ],
    },
    health: null,
    source: "auto",
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockView = view();
  mockActions.remove.mockResolvedValue(undefined);
  mockActions.rename.mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

it("expands model-scoped meters, renders Codex forecast and toggles favorites", async () => {
  const { rerender } = await render(<AccountDetailScreen />);
  expect(screen.getByText("Reset forecast")).toBeTruthy();
  await fireEvent.press(screen.getByText("Model quota compact"));
  expect(screen.getByText("History model")).toBeTruthy();
  expect(screen.getByText("Model quota expanded")).toBeTruthy();
  await fireEvent.press(screen.getByText("Model quota expanded"));
  expect(screen.queryByText("History model")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Add to favorites"));
  expect(mockActions.setFavorite).toHaveBeenCalledWith("account", true);
  mockView.favorite = true;
  await rerender(<AccountDetailScreen />);
  await fireEvent.press(screen.getByLabelText("Remove from favorites"));
  expect(mockActions.setFavorite).toHaveBeenLastCalledWith("account", false);
});

it("reports successful, skipped and failed refresh outcomes from the header", async () => {
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByLabelText("Refresh"));
  expect(mockPublic).toHaveBeenCalledTimes(1);
  await act(() =>
    mockRefresh.mock.calls
      .at(-1)![1]
      .onSuccess({ type: "skipped", reason: "paused" }),
  );
  expect(screen.queryByText("1 account updated")).toBeNull();
  await act(() =>
    mockRefresh.mock.calls
      .at(-1)![1]
      .onSuccess({ type: "ok", snapshot: mockView.snapshot }),
  );
  expect(screen.getByText(/Updated 1 account/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Dismiss"));
  await fireEvent.press(screen.getByLabelText("Refresh"));
  await act(() =>
    mockRefresh.mock.calls
      .at(-1)![1]
      .onSuccess({ type: "failed", kind: "network", message: "offline" }),
  );
  expect(screen.getByText(/could not be refreshed/)).toBeTruthy();
});

it("renames with trimming, cancels edits, and confirms account deletion", async () => {
  const alert = jest.spyOn(Alert, "alert");
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByText("Settings"));
  await fireEvent.press(screen.getByText("Rename"));
  await fireEvent.press(screen.getByText("Cancel"));
  expect(screen.queryByLabelText("Name")).toBeNull();
  await fireEvent.press(screen.getByText("Rename"));
  await fireEvent.changeText(screen.getByLabelText("Name"), "   ");
  await fireEvent.press(screen.getByText("Save"));
  expect(mockActions.rename).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("Rename"));
  await fireEvent.changeText(screen.getByLabelText("Name"), " Work ");
  await fireEvent(screen.getByLabelText("Name"), "submitEditing");
  expect(mockActions.rename).toHaveBeenCalledWith("account", "Work");
  await fireEvent.press(screen.getByText("Update connection"));
  expect(mockPush).toHaveBeenCalledWith("/reconnect/account");
  await fireEvent.press(screen.getByText("Pause refresh"));
  expect(mockActions.setPaused).toHaveBeenCalledWith("account", true);
  await fireEvent.press(screen.getByText("Remove account"));
  expect(mockActions.remove).not.toHaveBeenCalled();
  await act(async () => alert.mock.calls.at(-1)![2]![1].onPress!());
  expect(mockActions.remove).toHaveBeenCalledWith("account");
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("only persists changed price and renewal preferences and renders a near manual renewal", async () => {
  mockView.price = { amount: 20, currency: "USD", cycle: "monthly" };
  mockView.manualRenewsAt = "2026-10-07T12:00:00Z";
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByText("Settings"));
  expect(screen.getByText("Renews 2026-10-07T12:00:00Z")).toBeTruthy();
  await act(() => mockSubscription.onSavePrice(mockView.price));
  expect(mockActions.setPrice).not.toHaveBeenCalled();
  await act(() =>
    mockSubscription.onSavePrice({
      amount: 20,
      currency: "CNY",
      cycle: "monthly",
    }),
  );
  expect(mockActions.setPrice).toHaveBeenCalledWith("account", {
    amount: 20,
    currency: "CNY",
    cycle: "monthly",
  });
  await act(() =>
    mockSubscription.onSavePrice({
      amount: 30,
      currency: "USD",
      cycle: "yearly",
    }),
  );
  expect(mockActions.setPrice).toHaveBeenLastCalledWith("account", {
    amount: 30,
    currency: "USD",
    cycle: "yearly",
  });
  await act(() =>
    mockSubscription.onSavePrice({
      amount: 20,
      currency: "USD",
      cycle: "yearly",
    }),
  );
  expect(mockActions.setPrice).toHaveBeenLastCalledWith("account", {
    amount: 20,
    currency: "USD",
    cycle: "yearly",
  });
  await act(() =>
    mockSubscription.onSaveManualRenewal(mockView.manualRenewsAt!),
  );
  expect(mockActions.setManualRenewal).not.toHaveBeenCalled();
  await act(() => mockSubscription.onSaveManualRenewal(null));
  expect(mockActions.setManualRenewal).toHaveBeenCalledWith("account", null);
});

it("supports distant manual renewals and legacy account management without reconnect controls", async () => {
  mockView = {
    ...view("missing-provider"),
    meta: undefined,
    source: "legacy",
    snapshot: null,
    manualRenewsAt: "2027-02-01",
    account: {
      ...view().account,
      providerId: "missing-provider",
      label: "missing-provider",
      manual: { planName: "Archived", meters: [] },
    },
  };
  await render(<AccountDetailScreen />);
  expect(screen.getByText("Historical account (read-only)")).toBeTruthy();
  await fireEvent.press(screen.getByText("Settings"));
  expect(screen.getByText("Renews 2027-02-01")).toBeTruthy();
  expect(screen.queryByText("Update connection")).toBeNull();
  expect(screen.queryByText("Pause refresh")).toBeNull();
  expect(screen.queryByText("Account alert controls")).toBeNull();
  await act(() => mockSubscription.onSavePrice(undefined));
  expect(mockActions.setPrice).not.toHaveBeenCalled();
  await act(() => mockSubscription.onSaveManualRenewal("2027-04-01"));
  expect(mockActions.setManualRenewal).toHaveBeenCalledWith(
    "account",
    "2027-04-01",
  );
});

it.each([true, false])(
  "shows an expired credential reconnect action when provider support is %s",
  async (supported) => {
    mockView = view(supported ? "codex" : "missing");
    mockView.health = {
      accountId: "account",
      statusType: "authExpired",
      failures: 1,
    };
    await render(<AccountDetailScreen />);
    if (supported) {
      await fireEvent.press(screen.getByText("Sign in again"));
      expect(mockPush).toHaveBeenCalledWith("/reconnect/account");
    } else
      expect(
        screen.getByText(
          "The credential was rejected. Remove and add the account again.",
        ),
      ).toBeTruthy();
  },
);

it("offers key update for an API-key account with expired credentials", async () => {
  mockView = view("openrouter");
  mockView.account.authMethod = "apiKey";
  mockView.health = {
    accountId: "account",
    statusType: "authExpired",
    failures: 1,
  };
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByText("Update key"));
  expect(mockPush).toHaveBeenCalledWith("/reconnect/account");
});

it.each(["error", "stale"])(
  "renders the appropriate account message for %s",
  async (kind) => {
    mockView.health = {
      accountId: "account",
      statusType: kind as "error" | "stale",
      errorMessage: "A readable failure",
      failures: 1,
    };
    if (kind === "stale") mockView.snapshot!.fetchedAt = "2026-01-01T00:00:00Z";
    await render(<AccountDetailScreen />);
    if (kind === "error")
      expect(screen.getByText("A readable failure")).toBeTruthy();
    else expect(screen.queryByText("A readable failure")).toBeNull();
  },
);

it.each(["metadata", "new-api", "unknown", "latency", "version", "empty"])(
  "shows relay metadata and uncapped spending hints: %s",
  async (variant) => {
    mockView = view("relay");
    mockView.account.authMethod = "apiKey";
    mockView.account.label = "Relay";
    mockView.snapshot!.plan = variant === "new-api" ? "New API" : undefined;
    mockView.snapshot!.meters = [
      {
        id: "spend",
        label: "Spent",
        kind: { type: "amount", used: 2, unit: "USD" },
        scope: { type: "overall" },
      },
    ];
    if (variant === "metadata")
      mockView.relayMeta = {
        checkedAt: 1,
        type: "new-api",
        version: "v1",
        latencyMs: 12,
      };
    if (variant === "latency")
      mockView.relayMeta = { checkedAt: 1, type: "new-api", latencyMs: 12 };
    if (variant === "version")
      mockView.relayMeta = { checkedAt: 1, type: "new-api", version: "v1" };
    if (variant === "empty")
      mockView.relayMeta = { checkedAt: 1, type: "unknown" };
    await render(<AccountDetailScreen />);
    expect(screen.getByText("Relay")).toBeTruthy();
    if (variant === "metadata")
      expect(screen.getByText(/v1 · 12 ms/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Settings"));
    expect(screen.getByText("Subscription controls")).toBeTruthy();
  },
);

it("renders provider renewal without a duplicate manual renewal and resumes paused refresh", async () => {
  mockView.snapshot!.renewsAt = "2026-11-01";
  mockView.snapshot!.plan = "plus";
  mockView.manualRenewsAt = "2026-10-07";
  mockView.paused = true;
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByText("Settings"));
  expect(screen.queryByText("Renews 2026-10-07")).toBeNull();
  await fireEvent.press(screen.getByText("Resume refresh"));
  expect(mockActions.setPaused).toHaveBeenCalledWith("account", false);
});

it("omits an empty account caption and avoids persisting an unchanged absent renewal", async () => {
  mockView.account.label = mockView.meta!.name;
  mockView.snapshot = null;
  await render(<AccountDetailScreen />);
  expect(screen.getAllByText(mockView.meta!.name)).toHaveLength(1);
  await fireEvent.press(screen.getByText("Settings"));
  await act(() => mockSubscription.onSaveManualRenewal(null));
  expect(mockActions.setManualRenewal).not.toHaveBeenCalled();
});
