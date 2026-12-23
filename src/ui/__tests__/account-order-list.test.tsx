import { fireEvent, render, screen } from "@testing-library/react-native";

import type { AccountView } from "@/data/summary";
import { AccountOrderList } from "@/ui/account-order-list";

const view = (
  id: string,
  name: string,
  over: Partial<AccountView> = {},
): AccountView => ({
  account: {
    id,
    providerId: "zai",
    label: name,
    authMethod: "apiKey",
    sortOrder: 0,
    createdAt: 0,
  },
  meta: { id: "zai", name, automation: "spec", auth: ["apiKey"] },
  snapshot: null,
  health: null,
  source: "auto",
  ...over,
});

const noop = () => {};

describe("AccountOrderList", () => {
  it("shows a custom account hint independently of the paused state", async () => {
    const account = view("a", "Provider", {
      account: { ...view("a", "Provider").account, label: "Personal account" },
    });
    await render(
      <AccountOrderList
        views={[account]}
        pausedIds={new Set()}
        onOpen={noop}
        onMove={noop}
        onTogglePause={noop}
      />,
    );
    expect(screen.getByText("Provider")).toBeTruthy();
    expect(screen.getByText("Personal account")).toBeTruthy();
    expect(screen.queryByText("Paused")).toBeNull();
  });
  it("uses the raw provider id when metadata is unavailable and hides redundant row hints", async () => {
    const account = view("a", "future", {
      meta: undefined,
      account: { ...view("a", "future").account, providerId: "future" },
    });
    await render(
      <AccountOrderList
        views={[account]}
        pausedIds={new Set()}
        onOpen={noop}
        onMove={noop}
        onTogglePause={noop}
      />,
    );
    expect(screen.getAllByText("future")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "future" })).toBeTruthy();
  });
  it("lists accounts with their provider name, label hint and paused state", async () => {
    const views = [
      view("a", "Alpha"),
      view("b", "Beta", {
        account: { ...view("b", "Beta").account, label: "work" },
      }),
      view("c", "Gamma"),
    ];
    await render(
      <AccountOrderList
        views={views}
        pausedIds={new Set(["b"])}
        onOpen={noop}
        onMove={noop}
        onTogglePause={noop}
      />,
    );
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
    expect(screen.getByText("work")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Beta, Paused" })).toBeTruthy();
  });

  it("uses a relay account label as its own name", async () => {
    const relay = view("r", "ignored", {
      account: {
        ...view("r", "ignored").account,
        providerId: "relay",
        label: "My relay",
      },
      meta: {
        id: "relay",
        name: "API relay",
        automation: "spec",
        auth: ["apiKey"],
      },
    });
    await render(
      <AccountOrderList
        views={[relay]}
        pausedIds={new Set()}
        onOpen={noop}
        onMove={noop}
        onTogglePause={noop}
      />,
    );
    expect(screen.getByText("My relay")).toBeTruthy();
    expect(screen.queryByText("API relay")).toBeNull();
  });

  it("opens the account when its row is pressed", async () => {
    const onOpen = jest.fn();
    await render(
      <AccountOrderList
        views={[view("a", "Alpha"), view("b", "Beta")]}
        pausedIds={new Set()}
        onOpen={onOpen}
        onMove={noop}
        onTogglePause={noop}
      />,
    );
    await fireEvent.press(screen.getByRole("button", { name: "Alpha" }));
    expect(onOpen).toHaveBeenCalledWith("a");
  });

  it("reorders accounts by swapping with the adjacent row and disables the ends", async () => {
    const onMove = jest.fn();
    await render(
      <AccountOrderList
        views={[view("a", "Alpha"), view("b", "Beta"), view("c", "Gamma")]}
        pausedIds={new Set()}
        onOpen={noop}
        onMove={onMove}
        onTogglePause={noop}
      />,
    );
    const up = screen.getAllByRole("button", { name: "Move up" });
    const down = screen.getAllByRole("button", { name: "Move down" });
    expect(up[0].props.accessibilityState).toEqual({ disabled: true });
    expect(up[1].props.accessibilityState).toEqual({ disabled: false });
    expect(down[1].props.accessibilityState).toEqual({ disabled: false });
    expect(down[2].props.accessibilityState).toEqual({ disabled: true });

    await fireEvent.press(down[0]);
    expect(onMove).toHaveBeenLastCalledWith(["b", "a", "c"]);
    await fireEvent.press(up[1]);
    expect(onMove).toHaveBeenLastCalledWith(["b", "a", "c"]);
    await fireEvent.press(up[2]);
    expect(onMove).toHaveBeenLastCalledWith(["a", "c", "b"]);

    onMove.mockClear();
    await fireEvent.press(up[0]);
    await fireEvent.press(down[2]);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("pauses and resumes an account with a labelled toggle", async () => {
    const onTogglePause = jest.fn();
    const views = [view("a", "Alpha"), view("b", "Beta")];
    const { rerender } = await render(
      <AccountOrderList
        views={views}
        pausedIds={new Set()}
        onOpen={noop}
        onMove={noop}
        onTogglePause={onTogglePause}
      />,
    );
    const pause = screen.getAllByRole("button", { name: "Pause" });
    await fireEvent.press(pause[0]);
    expect(onTogglePause).toHaveBeenLastCalledWith("a", true);

    await rerender(
      <AccountOrderList
        views={views}
        pausedIds={new Set(["a"])}
        onOpen={noop}
        onMove={noop}
        onTogglePause={onTogglePause}
      />,
    );
    expect(screen.getByText("Paused")).toBeTruthy();
    const resume = screen.getAllByRole("button", { name: "Resume" });
    await fireEvent.press(resume[0]);
    expect(onTogglePause).toHaveBeenLastCalledWith("a", false);
  });
});
