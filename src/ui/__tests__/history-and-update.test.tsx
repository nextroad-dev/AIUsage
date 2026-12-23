import { fireEvent, render, screen } from "@testing-library/react-native";
import { useQuery } from "@tanstack/react-query";
import { Linking } from "react-native";

import type { Meter } from "@/core/types";
import { useServices } from "@/data/hooks";
import { MeterHistory } from "@/ui/meter-history";
import { UpdateNotice } from "@/ui/update-notice";

jest.mock("@tanstack/react-query", () => ({ useQuery: jest.fn() }));
jest.mock("@/data/hooks", () => ({ useServices: jest.fn() }));
jest.mock("react-native-svg", () => {
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: View,
    Line: (props: object) => <View testID="trend-segment" {...props} />,
    Circle: (props: object) => <View testID="trend-point" {...props} />,
  };
});
const query = jest.mocked(useQuery);
const services = jest.mocked(useServices);
const meter: Meter = {
  id: "requests",
  label: "Requests",
  scope: { type: "overall" },
  kind: { type: "percent", used: 40 },
};
const meterHistory = jest.fn(async () => []);
beforeEach(() => {
  jest.clearAllMocks();
  services.mockReturnValue({
    data: { repos: { snapshots: { meterHistory } } },
  } as never);
});

it("waits for history and distinguishes unavailable services from insufficient readings", async () => {
  query.mockReturnValue({ isLoading: true } as never);
  const view = await render(<MeterHistory accountId="a" meter={meter} />);
  expect(view.toJSON()).toBeNull();
  const options = query.mock.calls[0][0];
  expect(options.enabled).toBe(true);
  await (options.queryFn as () => Promise<unknown>)();
  expect(meterHistory).toHaveBeenCalledWith("a", meter);
  services.mockReturnValue({ data: undefined } as never);
  query.mockReturnValue({ isLoading: false } as never);
  await view.rerender(<MeterHistory accountId="a" meter={meter} />);
  expect(query.mock.calls.at(-1)?.[0].enabled).toBe(false);
  expect(screen.getByText("Not enough readings to show a trend.")).toBeTruthy();
});

it("draws nearby history segments, leaves long gaps, and annotates reset dates", async () => {
  const start = Date.parse("2026-10-01T00:00:00Z");
  query.mockReturnValue({
    data: [
      { at: start, value: 10 },
      { at: start + 1000, value: 20 },
      { at: start + 7 * 3600000, value: 40 },
    ],
    isLoading: false,
  } as never);
  await render(
    <MeterHistory
      accountId="a"
      meter={{ ...meter, resetsAt: "2026-10-10T00:00:00Z" }}
    />,
  );
  expect(screen.getAllByTestId("trend-point")).toHaveLength(3);
  expect(screen.getAllByTestId("trend-segment")).toHaveLength(1);
  expect(screen.getByText(/Reset date:/)).toBeTruthy();
  expect(screen.getByLabelText(/Reading/)).toBeTruthy();
});

it("handles flat, coincident amount readings without invalid coordinates", async () => {
  query.mockReturnValue({
    data: [
      { at: 1, value: 5 },
      { at: 1, value: 5 },
    ],
    isLoading: false,
  } as never);
  await render(
    <MeterHistory
      accountId="a"
      meter={{ ...meter, kind: { type: "amount", used: 5, unit: "USD" } }}
    />,
  );
  expect(screen.getByText("Last 35 days")).toBeTruthy();
  const line = screen.getByTestId("trend-segment");
  expect([line.props.x1, line.props.x2, line.props.y1, line.props.y2]).toEqual([
    4, 4, 76, 76,
  ]);
});

it("opens the release page and dismisses precisely the displayed release", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const dismiss = jest.fn();
  await render(
    <UpdateNotice
      release={{ version: "2.0.0", url: "https://example.com/release" }}
      onDismiss={dismiss}
    />,
  );
  await fireEvent.press(screen.getByRole("link"));
  expect(open).toHaveBeenCalledWith("https://example.com/release");
  await fireEvent.press(screen.getByText("Dismiss this version"));
  expect(dismiss).toHaveBeenCalledTimes(1);
  open.mockRestore();
});
