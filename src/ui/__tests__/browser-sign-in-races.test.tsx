import { act, render } from "@testing-library/react-native";

import { startCodexBrowserSignIn } from "@/providers/codex/browser";
import { BrowserSignInPanel } from "@/ui/browser-sign-in";

jest.mock("@/providers/codex/browser", () => ({
  startCodexBrowserSignIn: jest.fn(),
}));
const mockButtons = new Map<string, () => void>();
jest.mock("@/ui/controls", () => {
  const actual = jest.requireActual("@/ui/controls");
  return {
    ...actual,
    Button: (props: { title: string; onPress: () => void }) => {
      mockButtons.set(props.title, props.onPress);
      return <actual.Button {...props} />;
    },
  };
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const start = jest.mocked(startCodexBrowserSignIn);
const credential = { type: "oauth" as const, accessToken: "approved" };
const info = () => ({
  authorizationUrl: "https://example.com",
  redirectUri: "usage://callback",
  expiresAt: Date.now() + 100000,
  authorize: jest.fn(async () => credential),
  cancel: jest.fn(),
});
beforeEach(() => {
  jest.clearAllMocks();
  mockButtons.clear();
});

it("does not cancel an approval while the parent is saving", async () => {
  const approval = deferred<typeof credential>();
  const session = { ...info(), authorize: jest.fn(() => approval.promise) };
  start.mockResolvedValue(session);
  const saved = jest.fn();
  const view = await render(
    <BrowserSignInPanel provider="codex" onCredential={saved} />,
  );
  let pressing!: Promise<void>;
  await act(() => {
    pressing = Promise.resolve(mockButtons.get("Sign in with browser")!());
  });
  await view.rerender(
    <BrowserSignInPanel provider="codex" onCredential={saved} busy />,
  );
  await act(() => {
    mockButtons.get("Cancel")!();
  });
  expect(session.cancel).not.toHaveBeenCalled();
  await act(async () => {
    approval.resolve(credential);
    await pressing;
  });
  expect(saved).toHaveBeenCalledWith(credential);
});

it("guards queued starts while already starting or saving and rejects cancellation while saving", async () => {
  const pending = deferred<ReturnType<typeof info>>();
  start.mockReturnValue(pending.promise);
  const connect = deferred<void>();
  const saved = jest.fn(() => connect.promise);
  const view = await render(
    <BrowserSignInPanel provider="codex" onCredential={saved} />,
  );
  const clickStart = mockButtons.get("Sign in with browser")!;
  let starting!: Promise<void>;
  await act(() => {
    starting = Promise.resolve(clickStart());
  });
  await act(() => clickStart());
  expect(start).toHaveBeenCalledTimes(1);
  const approval = deferred<typeof credential>();
  const session = { ...info(), authorize: jest.fn(() => approval.promise) };
  await act(() => pending.resolve(session));
  const cancel = mockButtons.get("Cancel");
  expect(cancel).toBeDefined();
  await act(() => approval.resolve(credential));
  expect(saved).toHaveBeenCalledWith(credential);
  await act(() => {
    cancel!();
  });
  expect(session.cancel).not.toHaveBeenCalled();
  await view.rerender(
    <BrowserSignInPanel provider="codex" onCredential={saved} busy />,
  );
  await act(() => {
    void mockButtons.get("Sign in with browser")!();
  });
  expect(start).toHaveBeenCalledTimes(1);
  await view.unmount();
  await act(async () => {
    connect.resolve();
    await starting;
  });
  expect(saved).toHaveBeenCalledTimes(1);
});

it.each(["resolve", "reject"])(
  "ignores the startup %s after leaving the page",
  async (outcome) => {
    const pending = deferred<ReturnType<typeof info>>();
    start.mockReturnValue(pending.promise);
    const saved = jest.fn();
    const view = await render(
      <BrowserSignInPanel provider="codex" onCredential={saved} />,
    );
    let pressing!: Promise<void>;
    await act(() => {
      pressing = Promise.resolve(mockButtons.get("Sign in with browser")!());
    });
    await view.unmount();
    const session = info();
    await act(async () => {
      if (outcome === "resolve") pending.resolve(session);
      else pending.reject(new Error("late startup"));
      await pressing;
    });
    expect(saved).not.toHaveBeenCalled();
    expect(session.cancel).toHaveBeenCalledTimes(outcome === "resolve" ? 1 : 0);
  },
);
