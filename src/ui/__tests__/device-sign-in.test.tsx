import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Linking } from "react-native";

import { DeviceFlowError } from "@/authkit/device-flow";
import type { Credential } from "@/core/types";
import {
  beginDeviceSignIn,
  NotConfiguredError,
} from "@/providers/device-signin";
import { DeviceSignInPanel } from "@/ui/device-sign-in";
import { haptics } from "@/ui/haptics";

jest.mock("@/providers/device-signin", () => ({
  ...jest.requireActual("@/providers/device-signin"),
  beginDeviceSignIn: jest.fn(),
}));
const begin = jest.mocked(beginDeviceSignIn);
const credential: Credential = { type: "oauth", accessToken: "approved" };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => jest.clearAllMocks());

it("opens the approval page, then returns the approved credential and leaves the waiting state", async () => {
  const result = deferred<Credential>();
  const wait = jest.fn(() => result.promise);
  begin.mockResolvedValue({
    userCode: "ABCD",
    verificationUri: "https://example.com/approve",
    wait,
  });
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const saved = jest.fn();
  await render(<DeviceSignInPanel flow="githubDevice" onCredential={saved} />);
  await fireEvent.press(screen.getByText("Sign in"));
  expect(begin).toHaveBeenCalledWith("githubDevice");
  expect(screen.getByLabelText("Sign-in code").props.children).toBe("ABCD");
  await fireEvent.press(screen.getByText("Open sign-in page"));
  expect(open).toHaveBeenCalledWith("https://example.com/approve");
  await act(() => result.resolve(credential));
  expect(saved).toHaveBeenCalledWith(credential);
  expect(screen.queryByText("Waiting for approval…")).toBeNull();
  open.mockRestore();
});

it.each([
  [new NotConfiguredError("Missing client"), "Missing client", true],
  [new DeviceFlowError("expired"), "The code expired. Start again.", true],
  [new DeviceFlowError("denied"), "Sign-in was declined.", true],
  [new DeviceFlowError("cancelled"), "Sign-in was cancelled.", false],
  [new DeviceFlowError("failed", "Network detail"), "Network detail", true],
  [new Error("private response"), "Could not reach the service.", true],
])("shows safe sign-in failures %#", async (error, message, tactile) => {
  begin.mockRejectedValue(error);
  const feedback = jest.spyOn(haptics, "error");
  const saved = jest.fn();
  await render(<DeviceSignInPanel flow="codexDevice" onCredential={saved} />);
  await fireEvent.press(screen.getByText("Sign in"));
  expect(screen.getByText(message as string)).toBeTruthy();
  expect(saved).not.toHaveBeenCalled();
  expect(feedback).toHaveBeenCalledTimes(tactile ? 1 : 0);
  feedback.mockRestore();
});

it("cancels an outstanding approval and ignores both late credentials and failures", async () => {
  const first = deferred<Credential>();
  const second = deferred<Credential>();
  let signal: AbortSignal | undefined;
  begin.mockResolvedValueOnce({
    userCode: "ONE",
    verificationUri: "https://example.com",
    wait: (s) => {
      signal = s;
      return first.promise;
    },
  });
  begin.mockResolvedValueOnce({
    userCode: "TWO",
    verificationUri: "https://example.com",
    wait: () => second.promise,
  });
  const saved = jest.fn();
  const { unmount } = await render(
    <DeviceSignInPanel flow="codexDevice" onCredential={saved} />,
  );
  await fireEvent.press(screen.getByText("Sign in"));
  await fireEvent.press(screen.getByText("Cancel"));
  expect(signal?.aborted).toBe(true);
  await act(() => first.resolve(credential));
  expect(saved).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("Sign in"));
  await unmount();
  await act(() => second.reject(new Error("late")));
  expect(saved).not.toHaveBeenCalled();
});

it("ignores a device-code response arriving after unmount and reflects parent busy state", async () => {
  const start = deferred<Awaited<ReturnType<typeof beginDeviceSignIn>>>();
  begin.mockReturnValue(start.promise);
  const saved = jest.fn();
  const { unmount, rerender } = await render(
    <DeviceSignInPanel flow="codexDevice" onCredential={saved} busy />,
  );
  expect(screen.getByRole("button", { busy: true })).toBeTruthy();
  await rerender(
    <DeviceSignInPanel flow="codexDevice" onCredential={saved} busy={false} />,
  );
  await fireEvent.press(screen.getByText("Sign in"));
  expect(screen.getByRole("button", { busy: true })).toBeTruthy();
  await unmount();
  const wait = jest.fn();
  await act(() =>
    start.resolve({
      userCode: "LATE",
      verificationUri: "https://example.com",
      wait,
    }),
  );
  expect(wait).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});
