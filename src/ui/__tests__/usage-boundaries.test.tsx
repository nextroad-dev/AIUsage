import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions, Text } from "react-native";

import type { Meter } from "@/core/types";
import type { AccountView } from "@/data/summary";
import { createTranslator } from "@/i18n";
import { AccountCard } from "@/ui/account-card";
import { CompactRow, MeterRow } from "@/ui/meter-row";
import { statusLabel, StatusBadge } from "@/ui/status-badge";
import { windowFor } from "@/ui/window-bar";

const mockPreferences = {
  themeSetting: "light",
  accentSetting: "blue",
  meterDisplay: "used",
};
jest.mock("@/providers/preferences", () => ({
  usePreferences: () => mockPreferences,
}));
const NOW = new Date("2026-10-01T12:00:00Z");
const t = createTranslator("en");
const meter: Meter = {
  id: "weekly",
  label: "Weekly",
  kind: { type: "percent", used: 50 },
  scope: { type: "overall" },
  resetsAt: "2026-10-02T12:00:00Z",
};
const base: AccountView = {
  account: {
    id: "a",
    providerId: "future",
    label: "",
    authMethod: "apiKey",
    sortOrder: 0,
    createdAt: 0,
  },
  source: "auto",
  health: null,
  snapshot: null,
};
const snapshot = (meters: Meter[]) => ({
  providerId: "future",
  accountId: "a",
  fetchedAt: NOW.toISOString(),
  meters,
  status: { type: "ok" as const },
});

it("shows fallback provider identities, favorites and manual plan labels without duplicate subtitles", async () => {
  const view = await render(
    <AccountCard
      view={{ ...base, favorite: true }}
      now={NOW}
      onPress={jest.fn()}
    />,
  );
  expect(screen.getByText("future")).toBeTruthy();
  expect(screen.getByText("★")).toBeTruthy();
  await view.rerender(
    <AccountCard
      view={{
        ...base,
        meta: {
          id: "relay",
          name: "API relay",
          auth: ["apiKey"],
          automation: "spec",
        },
        account: {
          ...base.account,
          label: "My relay",
          manual: { planName: "Custom monthly", meters: [] },
        },
      }}
      now={NOW}
      onPress={jest.fn()}
    />,
  );
  expect(screen.getByText("My relay")).toBeTruthy();
  expect(screen.getByText("Custom monthly")).toBeTruthy();
  expect(screen.queryByText("API relay")).toBeNull();
});

it("reports unsupported and network errors even without timestamps or error metadata", async () => {
  const view = await render(
    <AccountCard
      view={{
        ...base,
        health: { accountId: "a", failures: 1, statusType: "unsupported" },
      }}
      now={NOW}
      onPress={jest.fn()}
    />,
  );
  expect(screen.getByText("Unsupported")).toBeTruthy();
  await view.rerender(
    <AccountCard
      view={{
        ...base,
        health: { accountId: "a", failures: 1, statusType: "stale" },
      }}
      now={NOW}
      onPress={jest.fn()}
    />,
  );
  expect(screen.getByText("Could not reach the service.")).toBeTruthy();
  await view.rerender(
    <AccountCard
      view={{
        ...base,
        snapshot: { ...snapshot([meter]), fetchedAt: "invalid" },
        health: { accountId: "a", failures: 1, statusType: "error" },
      }}
      now={NOW}
      onPress={jest.fn()}
    />,
  );
  expect(screen.getByText("Reading time unavailable")).toBeTruthy();
});

it("ranks known quotas above balances and keeps balance order stable when expanded", async () => {
  const balance = (id: string): Meter => ({
    id,
    label: id,
    kind: { type: "balance", value: 10, unit: "USD" },
    scope: { type: "overall" },
  });
  await render(
    <AccountCard
      view={{
        ...base,
        snapshot: snapshot([
          balance("First balance"),
          meter,
          balance("Second balance"),
          balance("Third balance"),
        ]),
      }}
      now={NOW}
      onPress={jest.fn()}
      footer={<Text>Custom footnote</Text>}
    />,
  );
  expect(screen.getByText("Custom footnote")).toBeTruthy();
  expect(screen.queryByText("Third balance")).toBeNull();
  await fireEvent.press(screen.getByText("+1 more"));
  expect(screen.getByText("Third balance")).toBeTruthy();
});

it("describes usage forecasts and spending burn in detailed and compact rows", async () => {
  const data = {
    ...base,
    forecasts: { weekly: { kind: "possible" as const } },
    burnStats: { weekly: { unit: "USD", todayBurn: 4 } },
  };
  const view = await render(<MeterRow meter={meter} now={NOW} view={data} />);
  expect(screen.getByText("Today $4.00")).toBeTruthy();
  expect(screen.getByText(/quota may run out/)).toBeTruthy();
  await view.rerender(<MeterRow meter={meter} now={NOW} view={data} compact />);
  expect(screen.queryByText("Today $4.00")).toBeNull();
  expect(screen.getByText(/quota may run out/)).toBeTruthy();
});

it("supports remaining quota display and unlimited/balance amount labels", async () => {
  mockPreferences.meterDisplay = "remaining";
  const view = await render(<MeterRow meter={meter} now={NOW} compact />);
  expect(screen.getByText("Weekly · Remaining")).toBeTruthy();
  expect(screen.getByText("50%")).toBeTruthy();
  const spend: Meter = {
    ...meter,
    resetsAt: undefined,
    kind: { type: "amount", used: 4, unit: "USD" },
  };
  await view.rerender(
    <MeterRow
      meter={spend}
      now={NOW}
      view={{ ...base, spendCaps: { weekly: 10 } }}
    />,
  );
  expect(screen.getByText("Weekly")).toBeTruthy();
  expect(screen.queryByText(/Resets in/)).toBeNull();
  await view.rerender(<MeterRow meter={spend} now={NOW} compact />);
  expect(screen.getByText("$4.00")).toBeTruthy();
  expect(screen.getByLabelText("Weekly, used $4.00")).toBeTruthy();
  const balance: Meter = {
    ...spend,
    kind: { type: "balance", value: 7, unit: "USD" },
  };
  await view.rerender(<MeterRow meter={balance} now={NOW} compact />);
  expect(screen.getByLabelText("Weekly, balance $7.00")).toBeTruthy();
  expect(windowFor(balance, t)).toEqual({
    fraction: undefined,
    used: "$7.00",
    label: "balance",
  });
  mockPreferences.meterDisplay = "used";
});

it("keeps compact rows readable at normal and large font scale with optional bars and suffixes", async () => {
  const window = Dimensions.get("window");
  Dimensions.set({ window: { ...window, fontScale: 1 } });
  try {
    const view = await render(
      <CompactRow
        title="Balance"
        color="blue"
        value="$3"
        valueColor="black"
        accessibilityLabel="Current balance"
      />,
    );
    expect(screen.getByText("Balance")).toBeTruthy();
    expect(screen.getByText("$3")).toBeTruthy();
    await view.rerender(
      <CompactRow
        title="Usage"
        color="blue"
        value="30%"
        fraction={0.3}
        valueColor="black"
        trailing="Soon"
        accessibilityLabel="Current usage"
      />,
    );
    expect(screen.getByText("Soon")).toBeTruthy();
    await act(() => Dimensions.set({ window: { ...window, fontScale: 2 } }));
    await view.rerender(
      <CompactRow
        title="Usage"
        color="blue"
        value="30%"
        fraction={0.3}
        valueColor="black"
        accessibilityLabel="Current usage"
      />,
    );
    expect(screen.getByText("30%")).toBeTruthy();
    expect(screen.queryByText("Soon")).toBeNull();
  } finally {
    await act(() => Dimensions.set({ window }));
  }
});

it("labels unsupported and both newly failed and previously successful error states", async () => {
  expect(statusLabel({ kind: "unsupported" }, NOW, t)).toBe("Unsupported");
  expect(statusLabel({ kind: "error" }, NOW, t)).toBe("Error");
  expect(
    statusLabel(
      { kind: "error", lastSuccessAt: NOW.getTime() - 3600000 },
      NOW,
      t,
    ),
  ).toBe("Error, data from 1h ago");
  await render(<StatusBadge status={{ kind: "unsupported" }} now={NOW} />);
  expect(screen.getByText("Unsupported")).toBeTruthy();
});
