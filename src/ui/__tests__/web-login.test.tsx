import { fireEvent, render, screen } from "@testing-library/react-native";

import { cookieModuleAvailable, webKitCookies } from "@/authkit/expo-cookies";
import type { CaptureSpec } from "@/authkit/webview-capture";
import { WebLoginPanel } from "@/ui/web-login";

jest.mock("react-native-webview", () => ({
  WebView: jest.requireActual("react-native").View,
}));
jest.mock("@/authkit/expo-cookies", () => ({
  cookieModuleAvailable: jest.fn(),
  webKitCookies: { get: jest.fn() },
}));
const spec: CaptureSpec = {
  loginUrl: "https://provider.example/login",
  cookieDomains: ["provider.example"],
  anyOfCookies: ["session"],
};
const available = jest.mocked(cookieModuleAvailable);
const get = jest.mocked(webKitCookies.get);
beforeEach(() => {
  jest.clearAllMocks();
  available.mockReturnValue(true);
  get.mockResolvedValue({});
});

it("allows provider top-level pages and any subframe, refuses foreign navigation, and captures native cookies once", async () => {
  const saved = jest.fn();
  await render(<WebLoginPanel spec={spec} onCredential={saved} />);
  const page = screen.getByLabelText("Provider sign-in page");
  expect(page.props.source.uri).toBe(spec.loginUrl);
  expect(
    page.props.onShouldStartLoadWithRequest({
      url: "https://foreign.example",
      isTopFrame: false,
    }),
  ).toBe(true);
  expect(
    page.props.onShouldStartLoadWithRequest({
      url: "https://provider.example/account",
    }),
  ).toBe(true);
  expect(
    page.props.onShouldStartLoadWithRequest({
      url: "https://foreign.example",
      isTopFrame: true,
    }),
  ).toBe(false);
  await fireEvent(page, "loadEnd");
  expect(saved).not.toHaveBeenCalled();
  expect(screen.queryByText(/No signed-in session/)).toBeNull();
  await fireEvent.press(screen.getByText("I’ve signed in"));
  expect(screen.getByText(/No signed-in session found yet/)).toBeTruthy();
  get.mockResolvedValue({ session: "native-token" });
  await fireEvent(page, "loadEnd");
  expect(saved).toHaveBeenCalledWith({
    type: "session",
    cookies: { session: "native-token" },
    storage: {},
  });
  await fireEvent.press(screen.getByText("I’ve signed in"));
  expect(saved).toHaveBeenCalledTimes(1);
});

it("uses page cookies when native capture is unavailable, and waits while the parent is busy", async () => {
  available.mockReturnValue(false);
  const saved = jest.fn();
  const { rerender } = await render(
    <WebLoginPanel spec={spec} onCredential={saved} busy />,
  );
  expect(screen.getByText(/cannot read protected cookies/)).toBeTruthy();
  const page = screen.getByLabelText("Provider sign-in page");
  await fireEvent(page, "message", {
    nativeEvent: { data: "session=document-token" },
  });
  await fireEvent(page, "loadEnd");
  expect(saved).not.toHaveBeenCalled();
  await rerender(
    <WebLoginPanel spec={spec} onCredential={saved} busy={false} />,
  );
  await fireEvent(screen.getByLabelText("Provider sign-in page"), "loadEnd");
  expect(saved).toHaveBeenCalledWith({
    type: "session",
    cookies: { session: "document-token" },
    storage: {},
  });
  expect(get).not.toHaveBeenCalled();
});

it("validates pasted cookies and returns to the provider page", async () => {
  const saved = jest.fn();
  await render(<WebLoginPanel spec={spec} onCredential={saved} />);
  await fireEvent.press(screen.getByText("Paste a cookie instead"));
  expect(screen.queryByLabelText("Provider sign-in page")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Check and add", disabled: true }),
  ).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Cookie"), "other=invalid");
  await fireEvent.press(screen.getByText("Check and add"));
  expect(
    screen.getByText("That text does not contain the expected session cookie."),
  ).toBeTruthy();
  expect(saved).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText("Cookie"), "session=pasted");
  await fireEvent.press(screen.getByText("Check and add"));
  expect(saved).toHaveBeenCalledWith({
    type: "session",
    cookies: { session: "pasted" },
    storage: {},
  });
  await fireEvent.press(screen.getByText("Back to sign-in page"));
  expect(screen.getByLabelText("Provider sign-in page")).toBeTruthy();
});
