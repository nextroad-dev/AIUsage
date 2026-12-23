import { act, render } from "@testing-library/react-native";
import type { ReactNode } from "react";

import type { AccountView } from "@/data/summary";
import { AccountOrderList } from "@/ui/account-order-list";

const mockActions: { label?: string; onPress?: () => void }[] = [];
jest.mock("@/ui/motion", () => ({
  ...jest.requireActual("@/ui/motion"),
  PressableScale: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => {
    mockActions.push({ label: accessibilityLabel, onPress });
    return children;
  },
}));

it("discards stale disabled move callbacks at the list boundaries", async () => {
  mockActions.length = 0;
  const view: AccountView = {
    account: {
      id: "a",
      providerId: "future",
      label: "",
      authMethod: "apiKey",
      sortOrder: 0,
      createdAt: 0,
    },
    meta: {
      id: "future",
      name: "Future",
      auth: ["apiKey"],
      automation: "spec",
    },
    source: "auto",
    health: null,
    snapshot: null,
  };
  const move = jest.fn();
  await render(
    <AccountOrderList
      views={[view]}
      pausedIds={new Set()}
      onOpen={jest.fn()}
      onMove={move}
      onTogglePause={jest.fn()}
    />,
  );
  await act(() => {
    mockActions.find((a) => a.label === "Move up")!.onPress!();
    mockActions.find((a) => a.label === "Move down")!.onPress!();
  });
  expect(move).not.toHaveBeenCalled();
});
