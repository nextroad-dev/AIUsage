import * as Notifications from "expo-notifications";

import {
  configureNotificationHandler,
  expoNotifier,
  getPermission,
  requestPermission,
} from "@/alerts/expo-notifier";
import type { AlertEvent } from "@/alerts/evaluate";

jest.mock("expo-notifications", () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
  SchedulableTriggerInputTypes: { DATE: "date" },
}));

const event: AlertEvent = {
  ruleId: "a|session|window-reset",
  cycleKey: "cycle",
  kind: "window-reset",
  accountId: "a",
  title: "Reset",
  body: "Quota available",
};

describe("Expo notifier adapter", () => {
  it("shows foreground banners and lists without sound or badges", async () => {
    configureNotificationHandler();
    const handler = jest.mocked(Notifications.setNotificationHandler).mock
      .calls[0][0]!;
    await expect(handler.handleNotification({} as never)).resolves.toEqual({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    });
  });

  it.each([
    [{ granted: true, canAskAgain: true }, "granted"],
    [{ granted: false, canAskAgain: true }, "undetermined"],
    [{ granted: false, canAskAgain: false }, "denied"],
  ] as const)("maps OS permission state %j to %s", async (state, expected) => {
    jest
      .mocked(Notifications.getPermissionsAsync)
      .mockResolvedValue(state as never);
    jest
      .mocked(Notifications.requestPermissionsAsync)
      .mockResolvedValue(state as never);
    await expect(getPermission()).resolves.toBe(expected);
    await expect(expoNotifier.permission()).resolves.toBe(expected);
    await expect(requestPermission()).resolves.toBe(expected);
  });

  it("uses immediate triggers for current events and stable identifiers for future resets", async () => {
    await expoNotifier.send(event);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith({
      identifier: undefined,
      content: {
        title: "Reset",
        body: "Quota available",
        data: { accountId: "a", kind: "window-reset" },
      },
      trigger: null,
    });
    const at = Date.parse("2026-10-07T00:00:00Z");
    await expoNotifier.send({ ...event, at });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        identifier: event.ruleId,
        trigger: { type: "date", date: new Date(at) },
      }),
    );
    jest
      .mocked(Notifications.getAllScheduledNotificationsAsync)
      .mockResolvedValue([
        { identifier: event.ruleId },
        { identifier: "other-feature" },
      ] as never);
    await expect(expoNotifier.scheduled()).resolves.toEqual([
      event.ruleId,
      "other-feature",
    ]);
    await expoNotifier.cancel(event.ruleId);
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(
      event.ruleId,
    );
  });
});
