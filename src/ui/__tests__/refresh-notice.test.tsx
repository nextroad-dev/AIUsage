import { act, fireEvent, render, screen } from "@testing-library/react-native";

import type { RefreshSummary } from "@/data/refresh-summary";
import { RefreshNotice } from "@/ui/refresh-notice";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

const partial: RefreshSummary = {
  kind: "partial",
  updated: 1,
  failed: [
    {
      accountId: "work",
      name: "ChatGPT / Codex · Work",
      kind: "network",
      message: "The request timed out.",
    },
    {
      accountId: "home",
      name: "ChatGPT / Codex · Home",
      kind: "invalid-credential",
      message: "secret-provider-error",
    },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

it.each<RefreshSummary>([partial, { kind: "timeout" }])(
  "keeps $kind feedback beyond seven seconds",
  async (summary) => {
    const onClose = jest.fn();
    await render(<RefreshNotice summary={summary} onClose={onClose} />);
    await act(() => jest.advanceTimersByTime(10_000));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  },
);

it("auto-dismisses only a real successful update and cancels the timer when replaced by a timeout", async () => {
  const onClose = jest.fn();
  const { rerender } = await render(
    <RefreshNotice summary={{ kind: "ok", updated: 1 }} onClose={onClose} />,
  );
  await act(() => jest.advanceTimersByTime(2500));
  expect(onClose).toHaveBeenCalledTimes(1);
  await rerender(
    <RefreshNotice summary={{ kind: "ok", updated: 2 }} onClose={onClose} />,
  );
  await rerender(
    <RefreshNotice summary={{ kind: "timeout" }} onClose={onClose} />,
  );
  await act(() => jest.advanceTimersByTime(10_000));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("navigates failure rows without dismissing the notice, with a separate close control", async () => {
  const onClose = jest.fn();
  await render(<RefreshNotice summary={partial} onClose={onClose} />);
  await fireEvent.press(
    screen.getByRole("button", { name: "Open ChatGPT / Codex · Home" }),
  );
  expect(mockPush).toHaveBeenCalledWith("/account/home");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByText("ChatGPT / Codex · Work")).toBeTruthy();
  expect(
    screen.getByText(
      "The credential was rejected. Re-enter or re-authorize this account.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("secret-provider-error")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Dismiss" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("retries only unique failed account IDs and leaves Retry-After visible", async () => {
  const onRetryFailed = jest.fn();
  const summary: RefreshSummary = {
    kind: "partial",
    updated: 2,
    failed: [
      {
        accountId: "limited",
        name: "Relay · Limited",
        kind: "rate-limited",
        message: "secret",
        retryAfterAt: Date.parse("2026-10-06T13:00:00Z"),
        skipped: true,
      },
      {
        accountId: "limited",
        name: "Relay · Limited",
        kind: "network",
        message: "",
      },
      {
        accountId: "other",
        name: "Relay · Other",
        kind: "network",
        message: "",
      },
      {
        accountId: "removed",
        name: "Removed",
        kind: "missing-account",
        message: "",
      },
      { name: "Older summary without an ID", message: "secret" },
    ],
  };
  const { rerender } = await render(
    <RefreshNotice
      summary={summary}
      onClose={jest.fn()}
      onRetryFailed={onRetryFailed}
    />,
  );
  expect(screen.getByText(/Retry after/)).toBeTruthy();
  expect(screen.queryByText("secret")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Retry failed accounts only" }),
  );
  expect(onRetryFailed).toHaveBeenCalledWith(["limited", "other"]);
  await rerender(
    <RefreshNotice
      summary={summary}
      onClose={jest.fn()}
      onRetryFailed={onRetryFailed}
      retrying
    />,
  );
  expect(
    screen.getByRole("button", {
      name: "Retry failed accounts only",
      disabled: true,
      busy: true,
    }),
  ).toBeTruthy();
});

it.each<RefreshSummary>([{ kind: "idle" }, { kind: "ok", updated: 0 }])(
  "does not announce a successful refresh when nothing updated",
  async (summary) => {
    const onClose = jest.fn();
    await render(<RefreshNotice summary={summary} onClose={onClose} />);
    expect(screen.getByText("No accounts were due for refresh.")).toBeTruthy();
    expect(screen.queryByText(/Updated 0/)).toBeNull();
    await act(() => jest.advanceTimersByTime(10_000));
    expect(onClose).not.toHaveBeenCalled();
  },
);
