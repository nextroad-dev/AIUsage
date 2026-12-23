import { act, fireEvent, render, screen } from "@testing-library/react-native";

import type { Biometric } from "@/authkit/biometric";
import { BiometricLockOverlay } from "@/ui/biometric-lock";

let mockPressUnlock: () => void;
jest.mock("@/ui/controls", () => {
  const actual = jest.requireActual("@/ui/controls");
  return {
    ...actual,
    Button: (props: {
      title: string;
      onPress: () => void;
      loading?: boolean;
    }) => {
      mockPressUnlock = props.onPress;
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

it("unlocks safely when the native biometric availability lookup rejects", async () => {
  const unlock = jest.fn();
  const biometric: Biometric = {
    isAvailable: jest.fn(async () => {
      throw new Error("unavailable");
    }),
    authenticate: jest.fn(),
  };
  await render(
    <BiometricLockOverlay locked onUnlock={unlock} biometric={biometric} />,
  );
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(biometric.authenticate).not.toHaveBeenCalled();
});

it("does not repeat a lock prompt when the parent supplies new callbacks", async () => {
  const biometric: Biometric = {
    isAvailable: jest.fn(async () => true),
    authenticate: jest.fn(async () => false),
  };
  const view = await render(
    <BiometricLockOverlay locked onUnlock={jest.fn()} biometric={biometric} />,
  );
  await view.rerender(
    <BiometricLockOverlay locked onUnlock={jest.fn()} biometric={biometric} />,
  );
  expect(biometric.authenticate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Authentication failed. Try again.")).toBeTruthy();
});

it("ignores availability responses after the cover unmounts", async () => {
  const available = deferred<boolean>();
  const unlock = jest.fn();
  const biometric: Biometric = {
    isAvailable: () => available.promise,
    authenticate: jest.fn(),
  };
  const view = await render(
    <BiometricLockOverlay locked onUnlock={unlock} biometric={biometric} />,
  );
  await view.unmount();
  await act(() => available.resolve(true));
  expect(biometric.authenticate).not.toHaveBeenCalled();
  expect(unlock).not.toHaveBeenCalled();
});

it.each(["resolve", "reject"])(
  "ignores a native authentication %s after unmount",
  async (outcome) => {
    const prompt = deferred<boolean>();
    const unlock = jest.fn();
    const active = jest.fn();
    const biometric: Biometric = {
      isAvailable: async () => true,
      authenticate: () => prompt.promise,
    };
    const view = await render(
      <BiometricLockOverlay
        locked
        onUnlock={unlock}
        biometric={biometric}
        onAuthenticatingChange={active}
      />,
    );
    await view.unmount();
    await act(() =>
      outcome === "resolve"
        ? prompt.resolve(true)
        : prompt.reject(new Error("native failed")),
    );
    expect(unlock).not.toHaveBeenCalled();
    expect(active.mock.calls).toEqual([[true], [false]]);
  },
);

it("guards queued unlock taps during a prompt and after unmount, and leaves rejected prompts retryable", async () => {
  const prompt = deferred<boolean>();
  const unlock = jest.fn();
  const available = jest.fn(async () => true);
  const biometric: Biometric = {
    isAvailable: available,
    authenticate: () => prompt.promise,
  };
  const view = await render(
    <BiometricLockOverlay locked onUnlock={unlock} biometric={biometric} />,
  );
  await act(() => mockPressUnlock());
  expect(available).toHaveBeenCalledTimes(1);
  await act(() => prompt.reject(new Error("prompt failed")));
  expect(screen.getByText("Authentication failed. Try again.")).toBeTruthy();
  await fireEvent(screen.getByText("AI Usage"), "requestClose");
  expect(unlock).not.toHaveBeenCalled();
  const queued = mockPressUnlock;
  await view.unmount();
  await act(() => queued());
  expect(available).toHaveBeenCalledTimes(2);
  expect(unlock).not.toHaveBeenCalled();
});
