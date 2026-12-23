import * as Expo from "expo";
import { Platform } from "react-native";

import type { AccountView } from "@/data/summary";
import { syncWidget, widgetProps } from "@/widgets/sync";

const mockUpdateTimeline = jest.fn();
jest.mock("@/widgets/usage-widget", () => ({
  __esModule: true,
  default: {
    updateTimeline: (...args: unknown[]) => mockUpdateTimeline(...args),
  },
}));
jest.mock("expo", () => ({ requireOptionalNativeModule: jest.fn() }));
const native = jest.mocked(Expo.requireOptionalNativeModule);
const originalOS = Platform.OS;
beforeEach(() => {
  jest.clearAllMocks();
  native.mockReturnValue({} as never);
  Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
});
afterEach(() =>
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: originalOS,
  }),
);

it("updates the iOS timeline and suppresses failures from the optional extension", async () => {
  await syncWidget([], new Date(1000));
  expect(mockUpdateTimeline).toHaveBeenCalledWith([
    expect.objectContaining({
      date: new Date(1000),
      props: expect.objectContaining({ accounts: [] }),
    }),
  ]);
  mockUpdateTimeline.mockImplementationOnce(() => {
    throw new Error("extension unavailable");
  });
  await expect(syncWidget([], new Date(1000))).resolves.toBeUndefined();
});

it("skips unavailable extensions and unsupported platforms", async () => {
  native.mockReturnValue(null);
  await syncWidget([], new Date(1000));
  expect(mockUpdateTimeline).not.toHaveBeenCalled();
  Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
  await syncWidget([], new Date(1000));
  expect(mockUpdateTimeline).not.toHaveBeenCalled();
});

it("uses metadata and provider fallback names for unlabeled widget accounts", () => {
  const base: AccountView = {
    account: {
      id: "a",
      providerId: "future",
      label: "",
      authMethod: "apiKey",
      createdAt: 0,
      sortOrder: 0,
    },
    source: "auto",
    health: null,
    snapshot: {
      accountId: "a",
      providerId: "future",
      fetchedAt: new Date(1000).toISOString(),
      status: { type: "ok" },
      meters: [
        {
          id: "m",
          label: "Balance",
          kind: { type: "balance", value: 2, unit: "USD" },
          scope: { type: "overall" },
        },
      ],
    },
  };
  expect(widgetProps([base], 1000).accounts[0].name).toBe("future");
  expect(
    widgetProps(
      [
        {
          ...base,
          meta: {
            id: "future",
            name: "Future Service",
            automation: "spec",
            auth: ["apiKey"],
          },
        },
      ],
      1000,
    ).accounts[0].name,
  ).toBe("Future Service");
});
