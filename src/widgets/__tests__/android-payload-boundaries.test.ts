import { buildAndroidWidgetPayload } from "@/widgets/android-payload";
import { widgetProps } from "@/widgets/sync";

jest.mock("@/widgets/sync", () => ({ widgetProps: jest.fn() }));
const props = jest.mocked(widgetProps);
const now = Date.parse("2026-12-23T00:00:00Z");

it("sanitizes non-finite widget fractions and handles due reset times in supplied widget props", () => {
  props.mockReturnValue({
    accounts: [
      {
        name: "Upgraded widget",
        meters: [
          { label: "Missing", short: "M", used: NaN },
          { label: "Due", short: "D", used: 0.5, resetsAt: now - 1 },
          { label: "Future", short: "F", used: 0.3, resetsAt: now + 3600000 },
        ],
      },
    ],
    emptyText: "Empty",
    resetsLabel: "Resets",
    dueLabel: "Due",
  });
  const result = buildAndroidWidgetPayload([], new Date(now));
  expect(result.accounts[0].meters[0]).toMatchObject({
    used: -1,
    pctText: "—",
    level: "unknown",
    resetText: "",
  });
  expect(result.accounts[0].meters[1]).toMatchObject({
    due: true,
    resetText: "Due",
  });
  expect(result.accounts[0].meters[2]).toMatchObject({ resetText: "1h0m" });
});
