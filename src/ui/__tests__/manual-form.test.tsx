import { fireEvent, render, screen } from "@testing-library/react-native";

import type { ManualAccountConfig } from "@/core/manual";
import type { ManualTemplateLike } from "@/core/manual-setup";
import { ManualForm } from "@/ui/manual-form";

const templates: ManualTemplateLike[] = [
  {
    planName: "Starter",
    priceMonthly: 10,
    currency: "USD",
    meters: [
      {
        id: "rolling",
        label: "Session",
        unit: "requests",
        limit: 50,
        window: { type: "rolling", hours: 5 },
      },
      {
        id: "weekly",
        label: "Weekly",
        unit: "%",
        percent: true,
        window: { type: "weekly" },
      },
      {
        id: "monthly",
        label: "Monthly",
        unit: "credits",
        window: { type: "monthly" },
      },
    ],
  },
  {
    planName: "Custom",
    meters: [
      {
        id: "daily",
        label: "Daily",
        unit: "tokens",
        window: { type: "daily" },
      },
    ],
  },
];

it("creates a manual plan with edited amounts and all reset controls", async () => {
  const submit = jest.fn();
  await render(
    <ManualForm
      templates={templates}
      submitLabel="Save manual"
      onSubmit={submit}
    />,
  );
  expect(screen.getByLabelText("Monthly price").props.value).toBe("10");
  await fireEvent.changeText(screen.getByLabelText("Plan name"), "Personal");
  await fireEvent.changeText(screen.getByLabelText("Monthly price"), "12,5");
  await fireEvent.changeText(screen.getByLabelText("Limit (requests)"), "75");
  await fireEvent.changeText(
    screen.getByLabelText("Current window started (minutes ago)"),
    "invalid",
  );
  await fireEvent.changeText(
    screen.getByLabelText("Current window started (minutes ago)"),
    "20",
  );
  await fireEvent.press(screen.getByRole("radio", { name: "Mon" }));
  await fireEvent.changeText(
    screen.getByLabelText("Resets on day of month"),
    "5",
  );
  expect(
    screen.getByRole("radio", { name: "Mon", checked: true }),
  ).toBeTruthy();
  await fireEvent.press(screen.getByText("Save manual"));
  const config = submit.mock.calls[0][0];
  expect(config).toMatchObject({
    planName: "Personal",
    priceMonthly: 12.5,
    currency: "USD",
  });
  expect(config.meters.map((m: { limit?: number }) => m.limit)).toEqual([
    75,
    100,
    undefined,
  ]);
  expect(new Date(config.meters[1].anchor).getDay()).toBe(1);
  expect(new Date(config.meters[2].anchor).getDate()).toBe(5);
  expect(
    Date.now() - Date.parse(config.meters[0].anchor),
  ).toBeGreaterThanOrEqual(20 * 60000);
});

it("switches templates, clears reset edits, and supports templates without price or amount limits", async () => {
  const submit = jest.fn();
  await render(
    <ManualForm templates={templates} submitLabel="Create" onSubmit={submit} />,
  );
  await fireEvent.changeText(
    screen.getByLabelText("Current window started (minutes ago)"),
    "60",
  );
  await fireEvent.press(screen.getByRole("radio", { name: "Custom" }));
  expect(screen.getByLabelText("Monthly price").props.value).toBe("");
  expect(screen.getByLabelText("Limit (tokens)").props.value).toBe("");
  expect(
    screen.queryByLabelText("Current window started (minutes ago)"),
  ).toBeNull();
  await fireEvent.press(screen.getByRole("radio", { name: "Starter" }));
  expect(screen.getByLabelText("Monthly price").props.value).toBe("10");
  expect(
    screen.getByLabelText("Current window started (minutes ago)").props.value,
  ).toBe("0");
  await fireEvent.press(screen.getByText("Create"));
  expect(submit.mock.calls[0][0].meters[0].limit).toBe(50);
});

it("edits existing unnamed manual plans while preserving reset anchors", async () => {
  const submit = jest.fn();
  const anchor = "2026-10-01T00:00:00.000Z";
  await render(
    <ManualForm
      templates={[]}
      existing={{
        meters: [
          {
            id: "daily",
            label: "Daily",
            unit: "credits",
            window: { type: "daily" },
            anchor,
          },
        ],
      }}
      submitLabel="Apply"
      onSubmit={submit}
    />,
  );
  expect(screen.getByLabelText("Plan name").props.value).toBe("");
  expect(screen.queryByRole("radio")).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Limit (credits)"), "30");
  await fireEvent.press(screen.getByText("Apply"));
  expect(submit.mock.calls[0][0].meters[0]).toMatchObject({
    anchor,
    limit: 30,
  });
});

it("keeps newly supplied meter inputs controlled when an existing plan changes", async () => {
  const submit = jest.fn();
  const existing: ManualAccountConfig = {
    planName: "Personal",
    meters: [
      {
        id: "daily",
        label: "Daily",
        unit: "credits",
        limit: 20,
        window: { type: "daily" },
        anchor: "2026-10-01T00:00:00.000Z",
      },
    ],
  };
  const { rerender } = await render(
    <ManualForm
      templates={[]}
      existing={existing}
      submitLabel="Apply"
      onSubmit={submit}
    />,
  );
  await fireEvent.changeText(screen.getByLabelText("Limit (credits)"), "25");

  await rerender(
    <ManualForm
      templates={[]}
      existing={{
        ...existing,
        meters: [
          ...existing.meters,
          {
            id: "weekly",
            label: "Weekly",
            unit: "requests",
            window: { type: "weekly" },
            anchor: "2026-10-02T00:00:00.000Z",
          },
        ],
      }}
      submitLabel="Apply"
      onSubmit={submit}
    />,
  );

  expect(screen.getByLabelText("Limit (credits)").props.value).toBe("25");
  expect(screen.getByLabelText("Limit (requests)").props.value).toBe("");
  await fireEvent.changeText(screen.getByLabelText("Limit (requests)"), "70");
  await fireEvent.press(screen.getByText("Apply"));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      meters: [
        expect.objectContaining({ id: "daily", limit: 25 }),
        expect.objectContaining({ id: "weekly", limit: 70 }),
      ],
    }),
  );
});
