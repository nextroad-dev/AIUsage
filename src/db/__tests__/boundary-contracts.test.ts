import { currentVersion, migrate } from "@/db/migrations";
import { createRepos } from "@/db/repos";
import type { Meter, UsageSnapshot } from "@/core/types";
import { memoryDriver } from "@/test-utils/sqlite";

const NOW = Date.parse("2026-10-06T12:00:00Z");
async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  await repos.accounts.create({
    id: "a",
    providerId: "p",
    authMethod: "apiKey",
    label: "A",
    createdAt: 1,
    region: "us",
  });
  return { db, repos };
}
const amount: Meter = {
  id: "spend",
  label: "Spend",
  kind: { type: "amount", used: 2, limit: 10, unit: "USD" },
  scope: { type: "model", name: "opus" },
  resetsAt: "2026-10-10T00:00:00Z",
};
const snapshot = (meters: Meter[]): UsageSnapshot => ({
  accountId: "a",
  providerId: "p",
  fetchedAt: new Date(NOW).toISOString(),
  status: { type: "ok" },
  meters,
});

describe("repository boundary contracts", () => {
  it("treats a missing version row and an empty migration set as a fresh database", async () => {
    const db = memoryDriver();
    jest.spyOn(db, "first").mockResolvedValue(null);
    expect(await currentVersion(db)).toBe(0);
    expect(await migrate(db, [])).toBe(0);
  });

  it("clears absent authentication regions and decodes old nullable snapshot fields safely", async () => {
    const { db, repos } = await setup();
    await repos.accounts.updateAuth("a", "oauthPkce");
    expect((await repos.accounts.get("a"))?.region).toBeUndefined();
    await repos.accounts.setAuthMethod("a", "manual");
    await repos.accounts.setManualConfig("a", {
      planName: "Historical",
      meters: [],
    });
    expect(await repos.accounts.get("a")).toMatchObject({
      authMethod: "manual",
      manual: { planName: "Historical", meters: [] },
    });
    await repos.snapshots.save({
      ...snapshot([
        amount,
        {
          ...amount,
          id: "balance",
          kind: { type: "balance", value: 2, unit: "USD" },
        },
      ]),
      renewsAt: "invalid",
      status: { type: "error", message: "failed" },
    });
    await db.run("UPDATE snapshots SET status_message=NULL");
    await db.run("UPDATE meter_samples SET unit=NULL");
    expect(await repos.snapshots.latest("a", "p")).toMatchObject({
      status: { type: "error", message: "" },
      renewsAt: undefined,
      meters: [
        { kind: { type: "amount", unit: "" } },
        { kind: { type: "balance", unit: "" } },
      ],
    });
    await db.run(
      "INSERT INTO account_health(account_id, failures) VALUES (?,?)",
      ["a", 0],
    );
    expect(await repos.health.get("a")).toMatchObject({
      accountId: "a",
      lastAttemptAt: undefined,
      statusType: undefined,
    });
  });

  it("matches historic amount readings by scope, unit and reset and filters unusable ratios", async () => {
    const { repos } = await setup();
    const unlimited: Meter = {
      ...amount,
      id: "credits",
      scope: { type: "overall" },
      resetsAt: undefined,
      kind: { type: "balance", value: 20, unit: "USD" },
    };
    const zero: Meter = {
      ...amount,
      id: "zero",
      kind: { type: "amount", used: 0, limit: 0, unit: "USD" },
    };
    await repos.snapshots.save(snapshot([amount, unlimited, zero]));
    expect(await repos.snapshots.meterHistory("a", amount)).toEqual([
      { at: NOW, value: 2 },
    ]);
    jest.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      expect(await repos.snapshots.meterHistory("a", unlimited)).toEqual([
        { at: NOW, value: 20 },
      ]);
      expect(
        await repos.snapshots.recentMeterSamples("a", [unlimited]),
      ).toEqual({
        credits: [{ at: NOW, value: 20 }],
      });
    } finally {
      jest.restoreAllMocks();
    }
    expect(await repos.snapshots.cycleSamples("a", [amount, zero])).toEqual({
      "spend:opus": [{ at: NOW, used: 0.2 }],
      "zero:opus": [],
    });
    expect(
      await repos.snapshots.meterHistory("a", {
        ...amount,
        kind: { type: "amount", used: 2, unit: "credits" },
      }),
    ).toEqual([]);
    expect(
      await repos.snapshots.meterHistory("a", {
        ...amount,
        resetsAt: undefined,
      }),
    ).toEqual([]);
  });
});
