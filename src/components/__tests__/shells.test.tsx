import { act, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Text } from "react-native";

import AppTabs from "@/components/app-tabs";
import { Screen } from "@/components/screen";
import { Colors } from "@/constants/theme";
import { haptics } from "@/ui/haptics";

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: (props: object) => {
    const { View } = jest.requireActual("react-native");
    return <View testID="safe-area" {...props} />;
  },
}));
jest.mock("@/components/keyboard", () => ({
  KeyboardAwareScrollView: (props: object) => {
    const { ScrollView } = jest.requireActual("react-native");
    return <ScrollView testID="keyboard-scroll" {...props} />;
  },
}));

jest.mock("expo-router/unstable-native-tabs", () => {
  const { View, Text } = jest.requireActual("react-native");
  const NativeTabs = (props: object) => (
    <View testID="native-tabs" {...props} />
  );
  const Trigger = (props: object) => <View {...props} />;
  Trigger.Label = Text;
  Trigger.Icon = function TabIcon(props: object) {
    return <View {...props} />;
  };
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

it("configures both native tab destinations with readable labels and scheme colors", async () => {
  await render(<AppTabs />);
  expect(screen.getByText("Usage")).toBeTruthy();
  expect(screen.getByText("Settings")).toBeTruthy();
  const tabs = screen.getByTestId("native-tabs");
  expect([Colors.light.background, Colors.dark.background]).toContain(
    tabs.props.backgroundColor,
  );
  expect(
    tabs.props.children.map(
      (tab: { props: { name: string } }) => tab.props.name,
    ),
  ).toEqual(["index", "settings"]);
});

it("keeps screen content keyboard accessible and adjusts safe edges and pull-to-refresh", async () => {
  const refresh = jest.fn();
  const feedback = jest.spyOn(haptics, "refresh");
  const view = await render(
    <Screen>
      <Text>Account form</Text>
    </Screen>,
  );
  expect(screen.getByText("Account form")).toBeTruthy();
  expect(screen.getByTestId("safe-area").props.edges).toEqual([
    "top",
    "left",
    "right",
  ]);
  expect(
    screen.getByTestId("keyboard-scroll").props.refreshControl,
  ).toBeUndefined();
  await view.rerender(
    <Screen onRefresh={refresh} refreshing safeTop={false}>
      <Text>Account form</Text>
    </Screen>,
  );
  expect(screen.getByTestId("safe-area").props.edges).toEqual([
    "left",
    "right",
  ]);
  expect(
    screen.getByTestId("keyboard-scroll").props.refreshControl.props.refreshing,
  ).toBe(true);
  await act(() =>
    screen
      .getByTestId("keyboard-scroll")
      .props.refreshControl.props.onRefresh(),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(feedback).toHaveBeenCalledTimes(1);
  feedback.mockRestore();
});

describe("optional keyboard controller", () => {
  it.each(["absent", "throws", "available"])(
    "uses the correct keyboard provider when native lookup is %s",
    (mode) => {
      let keyboard!: typeof import("@/components/keyboard");
      jest.isolateModules(() => {
        jest.dontMock("@/components/keyboard");
        jest.doMock("react-native", () => ({
          ScrollView: "PlainScrollView",
          TurboModuleRegistry: {
            get: () => {
              if (mode === "throws") throw new Error("old runtime");
              return mode === "available" ? {} : null;
            },
          },
        }));
        jest.doMock("react-native-keyboard-controller", () => ({
          KeyboardProvider: "NativeKeyboardProvider",
          KeyboardAwareScrollView: "NativeKeyboardScrollView",
        }));
        keyboard = jest.requireActual("@/components/keyboard");
      });
      const child: ReactNode = <Text>Editor</Text>;
      const provider = keyboard.KeyboardProvider({ children: child });
      expect(provider.props.children).toBe(child);
      if (mode === "available") {
        expect(provider.type).toBe("NativeKeyboardProvider");
        expect(provider.props).toMatchObject({
          statusBarTranslucent: true,
          navigationBarTranslucent: true,
        });
        expect(keyboard.KeyboardAwareScrollView).toBe(
          "NativeKeyboardScrollView",
        );
      } else {
        expect(keyboard.KeyboardAwareScrollView).toBe("PlainScrollView");
        expect(provider.props.statusBarTranslucent).toBeUndefined();
      }
      jest.dontMock("react-native");
      jest.dontMock("react-native-keyboard-controller");
    },
  );
});
