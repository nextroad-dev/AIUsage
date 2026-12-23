import { act, render } from "@testing-library/react-native";
import { AppState, Linking, type AppStateStatus } from "react-native";

import { AppLifecycle } from "@/components/app-lifecycle";

const mockRefresh = jest.fn();
const mockPush = jest.fn();
const mockInvalidate = jest.fn(async () => undefined);
const mockReconcile = jest.fn(async (..._args: unknown[]) => undefined);
const mockSettings = jest.fn(async () => null);
let mockServices: object | undefined;
let mockLast: unknown;
let mockLock: {
  locked: boolean;
  onUnlock: () => void;
  onAuthenticatingChange: (v: boolean) => void;
};
let mockLate: () => void;
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-notifications", () => ({
  useLastNotificationResponse: () => mockLast,
}));
jest.mock("@/providers/preferences", () => ({
  usePreferences: () => ({ biometricLock: true, biometricLoaded: true }),
}));
jest.mock("@/data/hooks", () => ({
  keys: { views: ["views"] },
  useServices: () => ({ data: mockServices }),
  useRefreshAll: () => ({ mutate: mockRefresh }),
}));
jest.mock("@/data/alert-schedules", () => ({
  reconcileAlertSchedules: (...args: unknown[]) => mockReconcile(...args),
}));
jest.mock("@/alerts/expo-notifier", () => ({
  configureNotificationHandler: jest.fn(),
}));
jest.mock("@/refresh/background", () => ({
  syncBackgroundRegistration: jest.fn(async () => undefined),
}));
jest.mock("@/refresh/coordinator", () => ({
  subscribeLateRefreshCompletion: (fn: () => void) => {
    mockLate = fn;
    return jest.fn();
  },
}));
jest.mock("@/ui/biometric-lock", () => ({
  BiometricLockOverlay: (props: typeof mockLock) => {
    mockLock = props;
    return null;
  },
}));

const restorations: (() => void)[] = [];
function replaceLinking(
  name: "getInitialURL" | "addEventListener",
  value: unknown,
) {
  const previous = Linking[name];
  Object.defineProperty(Linking, name, {
    configurable: true,
    writable: true,
    value,
  });
  restorations.push(() =>
    Object.defineProperty(Linking, name, {
      configurable: true,
      writable: true,
      value: previous,
    }),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  mockServices = {
    repos: { settings: { getJson: mockSettings } },
    cycleDeps: {},
  };
  mockLast = undefined;
});
afterEach(() => {
  while (restorations.length) restorations.pop()!();
  jest.restoreAllMocks();
});

it("waits for services without registering settings, foreground or deep-link work", async () => {
  mockServices = undefined;
  const link = jest.spyOn(Linking, "getInitialURL");
  await render(<AppLifecycle />);
  expect(mockSettings).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(mockRefresh).not.toHaveBeenCalled();
});

it.each(["throw-get", "throw-listen", "missing-apis", "missing-subscription"])(
  "degrades unavailable Linking runtime APIs: %s",
  async (mode) => {
    if (mode === "throw-get")
      replaceLinking("getInitialURL", () => {
        throw new Error("native not ready");
      });
    if (mode === "throw-listen")
      replaceLinking("addEventListener", () => {
        throw new Error("native not ready");
      });
    if (mode === "missing-apis") {
      replaceLinking("getInitialURL", undefined);
      replaceLinking("addEventListener", undefined);
    }
    if (mode === "missing-subscription")
      replaceLinking("addEventListener", () => undefined);
    const view = await render(<AppLifecycle />);
    await view.unmount();
    expect(mockRefresh).not.toHaveBeenCalled();
  },
);

it("opens notification accounts once and ignores missing or non-string account data", async () => {
  const notification = (id: string, data?: object) => ({
    notification: { request: { identifier: id, content: { data } } },
  });
  mockLast = notification("a", { accountId: "account-a" });
  const view = await render(<AppLifecycle />);
  expect(mockPush).toHaveBeenCalledWith("/account/account-a");
  mockLast = notification("a", { accountId: "account-a" });
  await view.rerender(<AppLifecycle />);
  expect(mockPush).toHaveBeenCalledTimes(1);
  mockLast = notification("b");
  await view.rerender(<AppLifecycle />);
  mockLast = notification("c", { accountId: 123 });
  await view.rerender(<AppLifecycle />);
  expect(mockPush).toHaveBeenCalledTimes(1);
});

it("ignores app transitions caused by the biometric sheet while refreshing views on late completion", async () => {
  const changes: ((state: AppStateStatus) => void)[] = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_kind, fn) => {
    changes.push(fn);
    return { remove: jest.fn() };
  });
  await render(<AppLifecycle />);
  await act(() => mockLock.onUnlock());
  expect(mockLock.locked).toBe(false);
  await act(() => {
    mockLock.onAuthenticatingChange(true);
    for (const fn of changes) fn("background");
  });
  expect(mockLock.locked).toBe(false);
  await act(() => {
    mockLock.onAuthenticatingChange(false);
    mockLate();
  });
  expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ["views"] });
});
