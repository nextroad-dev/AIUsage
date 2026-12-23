import { render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

import { BottomTabInset } from "@/constants/theme";
import type { AccountView } from "@/data/summary";
import { filterOverviewViews } from "@/ui/overview-filter";
import { ProviderIcon } from "@/ui/provider-icon";

jest.mock("@/providers/groups", () => ({ PROVIDER_GROUPS: [] }));
jest.mock("@/ui/provider-icons", () => ({
  providerIcons: {
    "evenodd-mark": {
      viewBox: "0 0 10 10",
      paths: [{ d: "M0 0 H10 V10 Z", evenOdd: true }],
    },
  },
}));
jest.mock("react-native-svg", () => {
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: View,
    Path: (props: object) => <View testID="provider-path" {...props} />,
  };
});

it("renders marks with even-odd fill rules", async () => {
  await render(<ProviderIcon providerId="evenodd-mark" />);
  expect(screen.getByTestId("provider-path").props.fillRule).toBe("evenodd");
});

it("falls back safely when the supported category list is empty and there is no snapshot", () => {
  const view: AccountView = {
    account: {
      id: "a",
      providerId: "unknown",
      label: "Unknown",
      authMethod: "apiKey",
      sortOrder: 0,
      createdAt: 0,
    },
    source: "auto",
    health: null,
    snapshot: null,
  };
  expect(filterOverviewViews([view], "attention")).toEqual([]);
  expect(filterOverviewViews([view], "subscriptions")).toEqual([]);
});

it("uses a zero bottom inset for an unsupported host platform", () => {
  const previous = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
  try {
    let inset: number | undefined;
    jest.isolateModules(() => {
      jest.doMock("react-native", () => ({
        Platform: {
          OS: "web",
          select: (choices: { default?: object }) => choices.default,
        },
      }));
      inset = jest.requireActual("@/constants/theme").BottomTabInset;
    });
    expect(inset).toBe(0);
    expect(BottomTabInset).toBeGreaterThanOrEqual(0);
  } finally {
    jest.dontMock("react-native");
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: previous,
    });
  }
});
