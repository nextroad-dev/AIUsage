import {
  dispatchAlerts,
  dispatchOneOffAlert,
  type Notifier,
} from "@/alerts/dispatch";
import { detectEarlyResets } from "@/alerts/early-reset";
import {
  evaluateAlerts,
  DEFAULT_ALERT_SETTINGS,
  type AlertEvent,
} from "@/alerts/evaluate";
import type { AccountView } from "@/data/summary";
import type { AlertRepo } from "@/db/repos";

const NOW = new Date("2026-10-06T12:00:00Z");
const view: AccountView = {
  account: {
    id: "a",
    providerId: "codex",
    label: "",
    authMethod: "oauthPkce",
    sortOrder: 0,
    createdAt: 1,
  },
  source: "auto",
  health: null,
  snapshot: {
    providerId: "codex",
    accountId: "a",
    fetchedAt: NOW.toISOString(),
    status: { type: "ok" },
    renewsAt: "2026-10-07T00:00:00Z",
    meters: [
      {
        id: "weekly",
        label: "Weekly",
        scope: { type: "overall" },
        kind: { type: "percent", used: 0 },
        resetsAt: "2026-10-13T00:00:00Z",
      },
      {
        id: "zero",
        label: "Zero",
        scope: { type: "overall" },
        kind: { type: "amount", used: 0, limit: 0, unit: "USD" },
      },
    ],
  },
};

describe("alert boundary contracts", () => {
  it("uses the provider ID for unnamed accounts and explains renewals within a day", () => {
    const events = evaluateAlerts({
      views: [view],
      settings: DEFAULT_ALERT_SETTINGS,
      overrides: [],
      now: NOW,
    });
    expect(events.find((e) => e.kind === "renewal-soon")?.body).toBe(
      "codex: ends or renews within a day.",
    );
    const reset = detectEarlyResets(
      [view],
      { a: { used: 90, resetsAt: NOW.getTime() + 2 * 86_400_000 } },
      NOW,
      true,
    );
    expect(reset.events[0].body).toBe("codex: the quota is available again.");
  });

  it("does not block immediate delivery when reading scheduled OS notifications fails", async () => {
    const notifier: Notifier = {
      permission: async () => "granted",
      scheduled: jest.fn().mockRejectedValue(new Error("OS unavailable")),
      cancel: jest.fn(),
      send: jest.fn(),
    };
    const alerts = {
      hasFired: jest.fn().mockResolvedValue(false),
      markFired: jest.fn(),
      clearFired: jest.fn(),
    } as unknown as AlertRepo;
    const event: AlertEvent = {
      ruleId: "r",
      cycleKey: "cycle",
      accountId: "a",
      kind: "early-reset",
      title: "Reset",
      body: "Ready",
      alsoMarkFired: [{ ruleId: "lower", cycleKey: "cycle" }],
    };
    await expect(
      dispatchAlerts([event], { notifier, alerts, now: () => NOW.getTime() }),
    ).resolves.toEqual({ sent: 1, skipped: 0 });
    await expect(
      dispatchOneOffAlert(event, {
        notifier,
        alerts,
        now: () => NOW.getTime(),
      }),
    ).resolves.toEqual({ sent: 1, skipped: 0 });
    expect(alerts.markFired).toHaveBeenCalledWith(
      "lower",
      "cycle",
      NOW.getTime(),
    );
  });
});
