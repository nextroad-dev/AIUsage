import { act, renderHook } from "@testing-library/react-native";
import * as Native from "react-native";
import * as ExpoHaptics from "expo-haptics";

import { Accents, Colors, isAccentName } from "@/constants/theme";
import type { Meter } from "@/core/types";
import type { AccountView } from "@/data/summary";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useEffectiveScheme, useTheme } from "@/hooks/use-theme";
import { createTranslator } from "@/i18n";
import { haptics } from "@/ui/haptics";
import {
  burnSummaryText,
  forecastText,
  meterTitle,
  renewalInfo,
  resetShort,
  resetText,
  useLevelColor,
} from "@/ui/meter-text";
import { formatPositiveNumberInput } from "@/ui/number-input";
import { defaultColumns, useOptionGrid } from "@/ui/option-grid";
import { unlimitedKeyHint } from "@/ui/relay-hints";
import { ACCENT_LABELS } from "@/ui/settings-labels";

const mockPreferences: {
  themeSetting: "system" | "dark" | "light";
  accentSetting: "blue" | "teal";
} = { themeSetting: "system", accentSetting: "blue" };
jest.mock("@/providers/preferences", () => ({
  usePreferences: () => mockPreferences,
}));
const t = createTranslator("en");
const now = new Date("2026-10-01T12:00:00Z");
const meter: Meter = {
  id: "m",
  label: "Usage",
  kind: { type: "percent", used: 50 },
  scope: { type: "overall" },
  resetsAt: "2026-10-02T12:00:00Z",
};
const view: AccountView = {
  account: {
    id: "a",
    providerId: "codex",
    label: "",
    authMethod: "apiKey",
    createdAt: 0,
    sortOrder: 0,
  },
  source: "auto",
  health: null,
  snapshot: null,
};
afterEach(() => jest.restoreAllMocks());

it.each([
  ["system", "dark", "dark"],
  ["system", "light", "light"],
  ["system", null, "light"],
  ["light", "dark", "light"],
  ["dark", "light", "dark"],
] as const)(
  "resolves theme %s against system %s as %s in every theme hook",
  async (setting, system, expected) => {
    mockPreferences.themeSetting = setting;
    mockPreferences.accentSetting = "teal";
    jest.spyOn(Native, "useColorScheme").mockReturnValue(system as never);
    const hook = await renderHook(() => ({
      theme: useTheme(),
      scheme: useEffectiveScheme(),
      oldScheme: useColorScheme(),
    }));
    expect(hook.result.current.scheme).toBe(expected);
    expect(hook.result.current.oldScheme).toBe(expected);
    expect(hook.result.current.theme).toEqual({
      ...Colors[expected],
      primary: Accents.teal,
    });
  },
);

it("names and validates every accent and maps usage levels to distinct readable theme colors", async () => {
  expect(Object.keys(ACCENT_LABELS)).toEqual(Object.keys(Accents));
  expect(isAccentName(undefined)).toBe(false);
  expect(isAccentName(1)).toBe(false);
  const hook = await renderHook(() => [
    useLevelColor("good"),
    useLevelColor("warn"),
    useLevelColor("bad"),
    useLevelColor("unknown"),
  ]);
  expect(new Set(hook.result.current).size).toBe(4);
});

it("formats missing, elapsed, model and future reset labels", () => {
  expect(
    meterTitle({ ...meter, scope: { type: "model", name: "model-a" } }, t),
  ).toBe("Usage (model-a)");
  expect(resetText({ ...meter, resetsAt: undefined }, now, t)).toBeUndefined();
  expect(resetShort({ ...meter, resetsAt: undefined }, now, t)).toBeUndefined();
  expect(resetText({ ...meter, resetsAt: now.toISOString() }, now, t)).toBe(
    "Reset due",
  );
  expect(resetShort({ ...meter, resetsAt: now.toISOString() }, now, t)).toBe(
    "Due",
  );
  expect(resetText(meter, now, t)).toBe("Resets in 1d 0h");
  expect(resetShort(meter, now, t)).toBe("1d0h");
});

it("suppresses absent and elapsed forecasts and describes possible and measured exhaustion", () => {
  expect(forecastText(view, meter, now, t)).toBeUndefined();
  const possible = { ...view, forecasts: { m: { kind: "possible" as const } } };
  expect(
    forecastText(possible, { ...meter, resetsAt: undefined }, now, t),
  ).toBeUndefined();
  expect(
    forecastText(possible, { ...meter, resetsAt: now.toISOString() }, now, t),
  ).toBeUndefined();
  expect(forecastText(possible, meter, now, t)).toContain("may run out");
  expect(
    forecastText(
      {
        ...view,
        forecasts: { m: { kind: "measured", at: now.getTime() - 1 } },
      },
      meter,
      now,
      t,
    ),
  ).toBeUndefined();
  expect(
    forecastText(
      {
        ...view,
        forecasts: {
          "m:opus": { kind: "measured", at: now.getTime() + 3600000 },
        },
      },
      { ...meter, scope: { type: "model", name: "opus" } },
      now,
      t,
    ),
  ).toBe("Runs out in 1h 0m at this pace");
});

it("formats plan end dates at day and week boundaries", () => {
  expect(renewalInfo(view, now, t)).toBeUndefined();
  expect(
    renewalInfo(
      { ...view, manualRenewsAt: new Date(now.getTime() - 1).toISOString() },
      now,
      t,
    ),
  ).toBeUndefined();
  expect(
    renewalInfo({ ...view, manualRenewsAt: now.toISOString() }, now, t),
  ).toMatchObject({
    soon: true,
    text: expect.stringContaining("within a day"),
  });
  expect(
    renewalInfo({ ...view, manualRenewsAt: "2026-10-09T12:00:00Z" }, now, t),
  ).toMatchObject({
    soon: false,
    text: expect.stringContaining("8 days left"),
  });
});

it("prints only meaningful daily burn, average and bounded remaining-time figures", () => {
  expect(burnSummaryText(view, meter, t)).toBeUndefined();
  for (const stats of [
    { unit: "USD" },
    { unit: "USD", todayBurn: 0, dailyAvg: 0, daysLeft: 365 },
  ]) {
    expect(
      burnSummaryText({ ...view, burnStats: { m: stats } }, meter, t),
    ).toBeUndefined();
  }
  expect(
    burnSummaryText(
      {
        ...view,
        burnStats: {
          m: { unit: "USD", todayBurn: 2, dailyAvg: 3, daysLeft: 0.2 },
        },
      },
      meter,
      t,
    ),
  ).toBe("Today $2.00 · Avg $3.00/day · ~1d left");
});

it("gives platform-specific unlimited-key quota guidance", () => {
  expect(unlimitedKeyHint("new-api", t)).toContain("Tokens page");
  expect(unlimitedKeyHint("one-api", t)).toContain("System Access Token");
  expect(unlimitedKeyHint("sub2api", t)).not.toContain("System Access Token");
});

it("measures explicit and automatic grids including zero-sized layout fallback", async () => {
  expect(defaultColumns([])).toBe(1);
  const hook = await renderHook(() => useOptionGrid(["A", "B"], 2));
  expect(hook.result.current.itemStyle).toEqual({
    flexGrow: 1,
    flexBasis: "50%",
  });
  await act(() =>
    hook.result.current.onLayout({
      nativeEvent: { layout: { width: 208 } },
    } as never),
  );
  expect(hook.result.current.itemStyle).toEqual({ width: 100, flexGrow: 0 });
});

it("keeps invalid saved numbers visible rather than converting them into valid thresholds", () => {
  for (const value of [0, -1, Infinity, NaN])
    expect(formatPositiveNumberInput(value)).toBe(String(value));
});

it("silently handles rejected device haptics while dispatching all feedback types", async () => {
  const notify = jest
    .spyOn(ExpoHaptics, "notificationAsync")
    .mockRejectedValue(new Error("unavailable"));
  const impact = jest.spyOn(ExpoHaptics, "impactAsync").mockResolvedValue();
  const select = jest.spyOn(ExpoHaptics, "selectionAsync").mockResolvedValue();
  haptics.tap();
  haptics.refresh();
  haptics.select();
  haptics.success();
  haptics.warning();
  haptics.error();
  await Promise.resolve();
  expect(notify).toHaveBeenCalledTimes(3);
  expect(impact).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledTimes(1);
});
