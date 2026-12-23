import { render, screen } from "@testing-library/react-native";

import { redirectSystemPath } from "@/app/+native-intent";
import RootLayout from "@/app/_layout";
import TabsLayout from "@/app/(tabs)/_layout";

let mockScheme = "light";
jest.mock("@/hooks/use-color-scheme", () => ({
  useColorScheme: () => mockScheme,
}));
jest.mock("@/refresh/background", () => ({}));
jest.mock("@/providers/preferences", () => ({
  PreferencesProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("@/components/keyboard", () => ({
  KeyboardProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/app-lifecycle", () => {
  const { Text } = jest.requireActual("react-native");
  return { AppLifecycle: () => <Text>Lifecycle active</Text> };
});
jest.mock("@/components/app-tabs", () => {
  const { Text } = jest.requireActual("react-native");
  return { __esModule: true, default: () => <Text>App tabs</Text> };
});
jest.mock("expo-router", () => {
  const { Text, View } = jest.requireActual("react-native");
  const Stack = ({ children }: { children: React.ReactNode }) => children;
  Stack.Screen = function RouteScreen({
    name,
    options,
  }: {
    name: string;
    options: { title: string };
  }) {
    return <Text>{`${name}: ${options.title}`}</Text>;
  };
  return {
    Stack,
    DarkTheme: { dark: true },
    DefaultTheme: { dark: false },
    ThemeProvider: ({
      children,
      value,
    }: {
      children: React.ReactNode;
      value: { dark: boolean };
    }) => (
      <View
        accessibilityLabel={value.dark ? "Dark navigation" : "Light navigation"}
      >
        {children}
      </View>
    ),
  };
});

it.each(["light", "dark"])(
  "sets the %s navigation theme and declares the app routes",
  async (scheme) => {
    mockScheme = scheme;
    await render(<RootLayout />);
    expect(
      screen.getByLabelText(
        scheme === "dark" ? "Dark navigation" : "Light navigation",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Lifecycle active")).toBeTruthy();
    for (const [name, title] of [
      ["(tabs)", "Usage"],
      ["account/[id]", "Details"],
      ["reconnect/[id]", "Update connection"],
      ["add/index", "Add account"],
      ["add/[providerId]", "Add account"],
      ["add/relay", "API relay"],
      ["add/custom-spec", "Custom API"],
      ["settings/appearance", "Language & appearance"],
      ["settings/accounts", "Accounts"],
      ["settings/alerts", "Alerts"],
      ["settings/data", "Data"],
      ["settings/backup", "Backup & restore"],
    ]) {
      expect(screen.getByText(`${name}: ${title}`)).toBeTruthy();
    }
  },
);
it("renders the app tabs through the route layout", async () => {
  await render(<TabsLayout />);
  expect(screen.getByText("App tabs")).toBeTruthy();
});
it("forwards normal deep links and strips orphaned OAuth callbacks", () => {
  expect(redirectSystemPath({ path: "/settings/data", initial: true })).toBe(
    "/settings/data",
  );
  expect(
    redirectSystemPath({
      path: "usage://oauth/codex?code=sensitive",
      initial: true,
    }),
  ).toBe("/add");
});
