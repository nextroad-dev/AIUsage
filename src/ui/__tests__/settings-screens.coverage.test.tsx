import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { Alert, Linking, Platform } from "react-native";

import SettingsScreen from "@/app/(tabs)/settings";
import AccountsSettingsScreen from "@/app/settings/accounts";
import AlertSettingsScreen from "@/app/settings/alerts";
import AppearanceSettingsScreen from "@/app/settings/appearance";
import DataSettingsScreen from "@/app/settings/data";
import { DEFAULT_ALERT_SETTINGS } from "@/alerts/evaluate";
import { DEFAULT_CURRENCY_DISPLAY } from "@/data/prices";
import type { AccountView } from "@/data/summary";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockUpdate = jest.fn();
const mockSend = jest.fn();
const mockRequest = jest.fn();
const mockRemoveAll = jest.fn();
const mockSetLock = jest.fn();
const mockAvailable = jest.fn();
const mockAuthenticate = jest.fn();
const mockInvalidate = jest.fn();
const mockLoadCurrency = jest.fn();
const mockSaveCurrency = jest.fn();
const mockGetServices = jest.fn();
const mockSetLocale = jest.fn();
const mockSetTheme = jest.fn();
const mockSetAccent = jest.fn();
const mockSetMeter = jest.fn();
const mockReorder = jest.fn();
const mockPause = jest.fn();
let mockLock = false;
let mockLoaded = true;
let mockPermission: string | undefined;
let mockBackground: string | undefined;
let mockSettings = structuredClone(DEFAULT_ALERT_SETTINGS);
let mockViews: { data?: AccountView[]; isLoading: boolean };
let mockVersion: string | undefined = "1.2.3";
let mockLockChange: (value: boolean) => void;

jest.mock("expo-constants", () => ({
  get expoConfig() {
    return { version: mockVersion };
  },
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack }),
}));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock("@/components/screen", () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/hooks/use-theme", () => ({
  useTheme: () => jest.requireActual("@/constants/theme").Colors.light,
}));
jest.mock("@/alerts/expo-notifier", () => ({
  expoNotifier: { send: (...args: unknown[]) => mockSend(...args) },
}));
jest.mock("@/authkit/biometric", () => ({
  expoBiometric: {
    isAvailable: () => mockAvailable(),
    authenticate: (...args: unknown[]) => mockAuthenticate(...args),
  },
}));
jest.mock("@/data/hooks", () => ({
  useAlertSettings: () => ({
    settings: mockSettings,
    loaded: mockLoaded,
    update: mockUpdate,
  }),
  useNotificationPermission: () => ({
    state: mockPermission,
    request: mockRequest,
  }),
  useBackgroundState: () => ({ data: mockBackground }),
  useAccountViews: () => mockViews,
  useAccountActions: () => ({
    removeAll: mockRemoveAll,
    reorder: mockReorder,
    setPaused: mockPause,
  }),
}));
jest.mock("@/data/services", () => ({ getServices: () => mockGetServices() }));
jest.mock("@/data/prices", () => ({
  ...jest.requireActual("@/data/prices"),
  getCurrencyDisplay: (...args: unknown[]) => mockLoadCurrency(...args),
  setCurrencyDisplay: (...args: unknown[]) => mockSaveCurrency(...args),
}));
jest.mock("@/providers/preferences", () => ({
  usePreferences: () => ({
    biometricLock: mockLock,
    setBiometricLock: mockSetLock,
    meterDisplay: "used",
    localeSetting: "system",
    themeSetting: "system",
    accentSetting: "blue",
    setLocaleSetting: mockSetLocale,
    setThemeSetting: mockSetTheme,
    setAccentSetting: mockSetAccent,
    setMeterDisplay: mockSetMeter,
  }),
}));
jest.mock("@/ui/toggles", () => {
  const actual = jest.requireActual("@/ui/toggles");
  const React = jest.requireActual("react");
  return {
    ...actual,
    ToggleRow: (props: {
      label: string;
      onChange: (value: boolean) => void;
    }) => {
      if (props.label === "App lock") mockLockChange = props.onChange;
      return React.createElement(actual.ToggleRow, props);
    },
  };
});
jest.mock("@/ui/account-order-list", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");
  return {
    AccountOrderList: ({
      views,
      pausedIds,
      onOpen,
      onMove,
      onTogglePause,
    }: {
      views: AccountView[];
      pausedIds: Set<string>;
      onOpen: (id: string) => void;
      onMove: (ids: string[]) => void;
      onTogglePause: (id: string, paused: boolean) => void;
    }) => (
      <View>
        <Text>{`Paused: ${[...pausedIds].join(",")}`}</Text>
        <Pressable onPress={() => onOpen(views[0].account.id)}>
          <Text>Open first account</Text>
        </Pressable>
        <Pressable
          onPress={() => onMove(views.map((v) => v.account.id).reverse())}
        >
          <Text>Reverse accounts</Text>
        </Pressable>
        <Pressable onPress={() => onTogglePause(views[0].account.id, true)}>
          <Text>Pause first account</Text>
        </Pressable>
      </View>
    ),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockVersion = "1.2.3";
  mockLock = false;
  mockLoaded = true;
  mockPermission = "granted";
  mockBackground = undefined;
  mockSettings = structuredClone(DEFAULT_ALERT_SETTINGS);
  mockViews = { data: [], isLoading: false };
  mockSend.mockResolvedValue(undefined);
  mockRemoveAll.mockResolvedValue(undefined);
  mockAvailable.mockResolvedValue(true);
  mockAuthenticate.mockResolvedValue(true);
  mockGetServices.mockResolvedValue({ repos: {} });
  mockLoadCurrency.mockResolvedValue(DEFAULT_CURRENCY_DISPLAY);
  mockSaveCurrency.mockImplementation(async (_repos, patch) => ({
    ...DEFAULT_CURRENCY_DISPLAY,
    ...patch,
  }));
});
afterEach(() => jest.restoreAllMocks());

it("opens each settings destination and external information link, including missing build metadata", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  const { rerender } = await render(<SettingsScreen />);
  for (const [name, path] of [
    ["Language & appearance", "appearance"],
    ["Accounts", "accounts"],
    ["Alerts", "alerts"],
    ["Data", "data"],
  ]) {
    await fireEvent.press(screen.getByText(name));
    expect(mockPush).toHaveBeenLastCalledWith(`/settings/${path}`);
  }
  await fireEvent.press(screen.getByText("GitHub"));
  expect(open).toHaveBeenLastCalledWith("https://github.com/nextroad-dev");
  await fireEvent.press(screen.getByText("Tip the author"));
  expect(open).toHaveBeenLastCalledWith("https://afdian.com/a/nextroad");
  expect(screen.getByText("AI Usage Version 1.2.3")).toBeTruthy();
  mockVersion = undefined;
  await rerender(<SettingsScreen />);
  expect(screen.getByText("AI Usage Version —")).toBeTruthy();
});

it("separates account loading, empty and populated states and forwards account operations", async () => {
  mockViews = { isLoading: true };
  const { rerender } = await render(<AccountsSettingsScreen />);
  expect(screen.queryByText("No accounts yet")).toBeNull();
  mockViews = { isLoading: false };
  await rerender(<AccountsSettingsScreen />);
  expect(screen.getByText("No accounts yet")).toBeTruthy();
  await fireEvent.press(screen.getByText("Add account"));
  expect(mockPush).toHaveBeenLastCalledWith("/add");
  mockViews = {
    isLoading: true,
    data: [
      { account: { id: "a" }, paused: true },
      { account: { id: "b" } },
    ] as AccountView[],
  };
  await rerender(<AccountsSettingsScreen />);
  expect(screen.getByText("Paused: a")).toBeTruthy();
  await fireEvent.press(screen.getByText("Open first account"));
  expect(mockPush).toHaveBeenLastCalledWith("/account/a");
  await fireEvent.press(screen.getByText("Reverse accounts"));
  expect(mockReorder).toHaveBeenCalledWith(["b", "a"]);
  await fireEvent.press(screen.getByText("Pause first account"));
  expect(mockPause).toHaveBeenCalledWith("a", true);
});

it("waits for stored alert preferences and notification permission", async () => {
  mockLoaded = false;
  const { rerender } = await render(<AlertSettingsScreen />);
  expect(screen.queryByText("Quota")).toBeNull();
  mockLoaded = true;
  mockPermission = undefined;
  await rerender(<AlertSettingsScreen />);
  expect(screen.queryByText("Quota")).toBeNull();
  mockPermission = "granted";
  await rerender(<AlertSettingsScreen />);
  expect(screen.getByText("Quota")).toBeTruthy();
});

it.each(["ios", "android"])(
  "opens system settings when notifications are denied on %s",
  async (os) => {
    jest.replaceProperty(Platform, "OS", os as typeof Platform.OS);
    const open = jest
      .spyOn(Linking, "openSettings")
      .mockResolvedValue(undefined);
    mockPermission = "denied";
    await render(<AlertSettingsScreen />);
    await fireEvent.press(
      screen.getByText(
        os === "ios" ? "Open iOS Settings" : "Open system settings",
      ),
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(mockRequest).not.toHaveBeenCalled();
  },
);

it("requests unknown notification permission, and hides quota controls when disabled", async () => {
  mockPermission = "undetermined";
  mockSettings.enabled = false;
  await render(<AlertSettingsScreen />);
  await fireEvent.press(screen.getByText("Allow notifications"));
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Notify when usage reaches")).toBeNull();
  expect(screen.queryByText("Remind me before a plan ends")).toBeNull();
});

it("saves all alert controls and sorted thresholds, with renewal and background states", async () => {
  mockBackground = "restricted";
  mockSettings.renewal.enabled = true;
  const { rerender } = await render(<AlertSettingsScreen />);
  for (const [label, patch] of [
    ["Usage alerts", { enabled: false }],
    ["Tell me when a window resets", { windowReset: false }],
    ["Tell me when Codex resets early", { earlyReset: false }],
    ["Warn when pace will run out before reset", { paceExhaust: false }],
    [
      "Remind me before a plan ends",
      { renewal: { ...mockSettings.renewal, enabled: false } },
    ],
    ["Tell me when a login expires", { authExpired: false }],
    ["Background refresh", { backgroundRefresh: false }],
  ] as const) {
    await fireEvent(screen.getAllByLabelText(label)[0], "valueChange", false);
    expect(mockUpdate).toHaveBeenLastCalledWith(patch);
  }
  await fireEvent.press(screen.getByText("1 days before"));
  expect(mockUpdate).toHaveBeenLastCalledWith({
    renewal: { ...mockSettings.renewal, days: 1 },
  });
  await fireEvent.press(screen.getByText("70%"));
  const thresholds = mockUpdate.mock.calls.at(-1)![0].thresholds as number[];
  expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
  expect(thresholds).toContain(0.7);
  expect(
    screen.getByText("Background refresh is restricted on this device."),
  ).toBeTruthy();
  mockSettings.renewal.enabled = false;
  await rerender(<AlertSettingsScreen />);
  expect(screen.queryByText("1 days before")).toBeNull();
});

it("sends a test alert and explains a send failure", async () => {
  const alert = jest.spyOn(Alert, "alert");
  await render(<AlertSettingsScreen />);
  await fireEvent.press(screen.getByText("Send a test notification"));
  expect(mockSend).toHaveBeenCalledWith(
    expect.objectContaining({ ruleId: "test", kind: "usage-over" }),
  );
  mockSend.mockRejectedValueOnce(new Error("native unavailable"));
  await fireEvent.press(screen.getByText("Send a test notification"));
  await waitFor(() =>
    expect(alert).toHaveBeenCalledWith(
      "Could not send the notification",
      "Check the notification permission.",
    ),
  );
});

it("forwards language, theme, accent and meter display preferences", async () => {
  await render(<AppearanceSettingsScreen />);
  await fireEvent.press(screen.getByText("Chinese"));
  expect(mockSetLocale).toHaveBeenCalledWith("zh");
  await fireEvent.press(screen.getByText("Dark"));
  expect(mockSetTheme).toHaveBeenCalledWith("dark");
  await fireEvent.press(screen.getByText("Remaining"));
  expect(mockSetMeter).toHaveBeenCalledWith("remaining");
  await fireEvent.press(screen.getByLabelText("Green"));
  expect(mockSetAccent).toHaveBeenCalledWith("green");
});

it("loads currency preferences, validates rates and saves a comma decimal", async () => {
  mockLoadCurrency.mockResolvedValue({
    ...DEFAULT_CURRENCY_DISPLAY,
    displayCurrency: "CNY",
    usdToCny: 7.2,
  });
  await render(<AppearanceSettingsScreen />);
  await waitFor(() =>
    expect(screen.getByLabelText("USD to CNY rate").props.value).toBe("7.2"),
  );
  for (const rate of ["NaN", "0", "1000"]) {
    await fireEvent.changeText(screen.getByLabelText("USD to CNY rate"), rate);
    await fireEvent(screen.getByLabelText("USD to CNY rate"), "blur");
    expect(screen.getByText("Enter a rate between 0 and 1000")).toBeTruthy();
  }
  await fireEvent.changeText(screen.getByLabelText("USD to CNY rate"), " 7,3 ");
  await fireEvent(screen.getByLabelText("USD to CNY rate"), "submitEditing");
  expect(mockSaveCurrency).toHaveBeenLastCalledWith({}, { usdToCny: 7.3 });
  await waitFor(() =>
    expect(mockInvalidate).toHaveBeenCalledWith({
      queryKey: ["currencyDisplay"],
    }),
  );
  await fireEvent.press(screen.getByText("Off"));
  expect(mockSaveCurrency).toHaveBeenLastCalledWith(
    {},
    { displayCurrency: "none" },
  );
  expect(screen.queryByLabelText("USD to CNY rate")).toBeNull();
});

it("keeps edits made before currency loading finishes and handles storage failures", async () => {
  let resolve!: (value: typeof DEFAULT_CURRENCY_DISPLAY) => void;
  mockLoadCurrency.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  mockSaveCurrency.mockRejectedValueOnce(new Error("disk"));
  await render(<AppearanceSettingsScreen />);
  await fireEvent.press(screen.getByText("USD $"));
  await act(async () =>
    resolve({ ...DEFAULT_CURRENCY_DISPLAY, displayCurrency: "none" }),
  );
  expect(screen.getByLabelText("USD to CNY rate")).toBeTruthy();
});

it("ignores currency loading after unmount and a failed initial read", async () => {
  let resolve!: (value: typeof DEFAULT_CURRENCY_DISPLAY) => void;
  mockLoadCurrency.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { unmount } = await render(<AppearanceSettingsScreen />);
  await unmount();
  await act(async () => resolve(DEFAULT_CURRENCY_DISPLAY));
  expect(mockSaveCurrency).not.toHaveBeenCalled();
  mockLoadCurrency.mockRejectedValueOnce(new Error("disk"));
  await render(<AppearanceSettingsScreen />);
  expect(screen.getByText("Currency")).toBeTruthy();
});

it.each([false, true])(
  "keeps the security preference when biometric enrollment is unavailable (%s)",
  async (throws) => {
    const alert = jest.spyOn(Alert, "alert");
    if (throws) mockAvailable.mockRejectedValueOnce(new Error("unavailable"));
    else mockAvailable.mockResolvedValueOnce(false);
    await render(<DataSettingsScreen />);
    await fireEvent(screen.getByLabelText("App lock"), "valueChange", true);
    expect(mockSetLock).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      "Biometric lock unavailable",
      expect.any(String),
    );
  },
);

it.each([true, false])(
  "only enables app lock after successful authentication: %s",
  async (success) => {
    mockAuthenticate.mockResolvedValueOnce(success);
    await render(<DataSettingsScreen />);
    await fireEvent(screen.getByLabelText("App lock"), "valueChange", true);
    expect(mockAuthenticate).toHaveBeenCalledWith("Unlock AI Usage");
    if (success) expect(mockSetLock).toHaveBeenCalledWith(true);
    else expect(mockSetLock).not.toHaveBeenCalled();
  },
);

it.each([
  [true, true],
  [true, false],
  [false, false],
])(
  "disables app lock with availability %s and authentication %s",
  async (available, success) => {
    mockLock = true;
    mockAvailable.mockResolvedValue(available);
    mockAuthenticate.mockResolvedValue(success);
    await render(<DataSettingsScreen />);
    await fireEvent(screen.getByLabelText("App lock"), "valueChange", false);
    if (!available || success) expect(mockSetLock).toHaveBeenCalledWith(false);
    else expect(mockSetLock).not.toHaveBeenCalled();
  },
);

it("clears authenticating state after a prompt rejects and prevents duplicate prompts", async () => {
  let reject!: (e: Error) => void;
  mockAuthenticate.mockImplementationOnce(
    () =>
      new Promise((_r, j) => {
        reject = j;
      }),
  );
  await render(<DataSettingsScreen />);
  await fireEvent(screen.getByLabelText("App lock"), "valueChange", true);
  const toggle = screen.getByLabelText("App lock");
  expect(toggle.props.disabled).toBe(true);
  await act(() => mockLockChange(true));
  expect(mockAuthenticate).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error("cancelled")));
  expect(screen.getByLabelText("App lock").props.disabled).toBe(false);
  expect(mockSetLock).not.toHaveBeenCalled();
});

it.each([false, true])(
  "requires destructive confirmation and handles delete failure: %s",
  async (failure) => {
    const alert = jest.spyOn(Alert, "alert");
    if (failure) mockRemoveAll.mockRejectedValueOnce(new Error("disk"));
    await render(<DataSettingsScreen />);
    await fireEvent.press(screen.getByText("Backup & restore"));
    expect(mockPush).toHaveBeenCalledWith("/settings/backup");
    await fireEvent.press(screen.getByText("Delete all data"));
    expect(mockRemoveAll).not.toHaveBeenCalled();
    await act(async () => alert.mock.calls[0][2]![1].onPress!());
    expect(mockRemoveAll).toHaveBeenCalledTimes(1);
    if (failure) {
      expect(alert).toHaveBeenLastCalledWith(
        "Some data could not be deleted",
        expect.any(String),
      );
      expect(mockBack).not.toHaveBeenCalled();
    } else expect(mockBack).toHaveBeenCalledTimes(1);
  },
);
