import { accountFreshness } from "@/data/freshness";
import {
  chanceBand,
  chanceBandText,
  errorText,
  localEventTime,
} from "@/data/codex-reset/format";
import {
  convertCurrencyTotals,
  getManualRenewals,
  getPrices,
} from "@/data/prices";
import { accountName, safeRefreshMessage } from "@/data/refresh-summary";
import {
  nextRenewal,
  orderViews,
  sortViews,
  subscriptionTotals,
  type AccountView,
} from "@/data/summary";
import {
  compareVersions,
  fetchLatestRelease,
  RELEASES_API,
} from "@/data/update-check";
import { createTranslator } from "@/i18n";
import { fakeFetch, NOW } from "@/test-utils/fetch";
import type { Repos } from "@/db/repos";
import { createRepos } from "@/db/repos";
import { migrate } from "@/db/migrations";
import { memoryDriver } from "@/test-utils/sqlite";
import { loadView } from "@/data/load";

const view = (id: string, renewsAt?: string): AccountView => ({
  account: {
    id,
    providerId: "codex",
    label: "",
    authMethod: "oauthPkce",
    createdAt: 0,
    sortOrder: 0,
  },
  snapshot: {
    providerId: "codex",
    accountId: id,
    status: { type: "ok" },
    meters: [],
    fetchedAt: NOW.toISOString(),
    renewsAt,
  },
  health: null,
  source: "auto",
});

describe("stored data boundaries", () => {
  it("ignores null price maps and non-object renewal maps", async () => {
    const getJson = jest.fn().mockResolvedValue(null);
    const repos = { settings: { getJson } } as unknown as Repos;
    await expect(getPrices(repos)).resolves.toEqual({});
    await expect(getManualRenewals(repos)).resolves.toEqual({});
    getJson.mockResolvedValueOnce(15);
    await expect(getManualRenewals(repos)).resolves.toEqual({});
    expect(
      convertCurrencyTotals(
        { USD: Number.MAX_VALUE, CNY: 1 },
        { displayCurrency: "CNY", usdToCny: 7.2 },
      ),
    ).toBeUndefined();
  });

  it("falls back to USD for historical plan prices without a currency", () => {
    const v = view("a");
    v.account.manual = { priceMonthly: 20, meters: [] };
    expect(subscriptionTotals([v])).toEqual({ USD: 20 });
    expect(accountName(v)).toBe("codex");
    expect(safeRefreshMessage("unsupported")).toContain("not recognized");
    expect(safeRefreshMessage("no-plugin")).toContain("not available");
    expect(
      safeRefreshMessage(
        "rate-limited",
        "Refresh was skipped. Please wait before retrying.",
      ),
    ).toBe("Refresh was skipped. Please wait before retrying.");
  });

  it("selects the nearest future renewal and skips missing, expired and paused plans", () => {
    const early = view("early", "2026-10-07T00:00:00Z");
    const late = view("late", "2026-11-01T00:00:00Z");
    expect(
      nextRenewal(
        [
          view("missing"),
          view("old", "2020-01-01T00:00:00Z"),
          late,
          early,
          { ...view("paused", "2026-10-06T13:00:00Z"), paused: true },
          late,
        ],
        NOW,
      ),
    ).toEqual({ view: early, at: Date.parse("2026-10-07T00:00:00Z") });
    expect(nextRenewal([], NOW)).toBeUndefined();
  });

  it("accepts an unlimited amount reading without a limit", () => {
    const v = view("a");
    v.snapshot!.meters = [
      {
        id: "spend",
        label: "Spend",
        scope: { type: "overall" },
        kind: { type: "amount", used: 2, unit: "USD" },
      },
    ];
    expect(accountFreshness(v, NOW.getTime())).toEqual({
      kind: "fresh",
      observedAt: NOW.getTime(),
    });
    v.snapshot!.meters[0].kind = {
      type: "amount",
      used: 2,
      limit: 10,
      unit: "USD",
    };
    expect(accountFreshness(v, NOW.getTime()).kind).toBe("fresh");
    v.snapshot!.meters[0].kind = {
      type: "amount",
      used: 2,
      limit: Infinity,
      unit: "USD",
    };
    expect(accountFreshness(v, NOW.getTime()).kind).toBe("missing");
  });

  it("renders public forecast errors and events across calendar years", () => {
    const t = createTranslator("en");
    expect(localEventTime("2025-12-20T12:00:00Z", "en", NOW)).toContain("2025");
    expect(localEventTime("2026-09-20T12:00:00Z", "en", NOW)).not.toContain(
      "2026",
    );
    expect(localEventTime("2026-09-20T12:00:00Z", "en")).toContain("2026");
    expect(errorText("rate-limited", t)).toContain("rate limited");
    expect(errorText("timeout", t)).toContain("timed out");
    expect(errorText("invalid", t)).toContain("unrecognized");
    expect(chanceBandText("high", t)).toBe("High");
    expect(chanceBandText("possible", t)).toBe("Possible");
    expect(chanceBandText("low", t)).toBe("Low");
    expect(chanceBandText(undefined, t)).toBe("Unknown");
    expect([null, undefined, NaN, 1, 20, 50].map(chanceBand)).toEqual([
      undefined,
      undefined,
      undefined,
      "low",
      "possible",
      "high",
    ]);
    expect(localEventTime(undefined, "en", NOW)).toBe("—");
    expect(localEventTime("invalid", "en", NOW)).toBe("—");
    expect(localEventTime(NOW.toISOString(), "en", NOW)).toContain("Today");
    expect(localEventTime("2026-10-05T12:00:00Z", "en", NOW)).toContain(
      "Yesterday",
    );
    expect(localEventTime(NOW.toISOString(), "zh", NOW)).toContain("今天");
    expect(errorText(undefined, t)).toContain("unavailable");
  });

  it("uses stable user and creation order to break equal attention scores", () => {
    const a = view("a");
    const b = view("b");
    b.account.createdAt = 2;
    const broken = {
      ...view("broken"),
      health: { accountId: "broken", failures: 0, statusType: "unsupported" },
    };
    const paused = { ...view("paused"), paused: true };
    expect(sortViews([b, a, broken]).map((v) => v.account.id)).toEqual([
      "broken",
      "a",
      "b",
    ]);
    expect(orderViews([paused, b, a]).map((v) => v.account.id)).toEqual([
      "a",
      "b",
      "paused",
    ]);
  });

  it("compares missing version components and rejects malformed or failed release responses", async () => {
    expect(compareVersions("1.0.0", "1")).toBe(0);
    const f = fakeFetch({
      [RELEASES_API]: { json: { tag_name: 42, html_url: "url" } },
    });
    await expect(fetchLatestRelease(f.fetch)).resolves.toBeUndefined();
    const invalidUrl = fakeFetch({
      [RELEASES_API]: { json: { tag_name: "1.0", html_url: false } },
    });
    await expect(fetchLatestRelease(invalidUrl.fetch)).resolves.toBeUndefined();
    await expect(
      fetchLatestRelease(jest.fn().mockRejectedValue(new Error("offline"))),
    ).resolves.toBeUndefined();
  });

  it("treats an absent history key as no earlier balance observations", async () => {
    const db = memoryDriver();
    await migrate(db);
    const repos = createRepos(db);
    await repos.accounts.create({
      id: "a",
      providerId: "poe",
      label: "A",
      authMethod: "apiKey",
      createdAt: 1,
    });
    await repos.snapshots.save({
      providerId: "poe",
      accountId: "a",
      fetchedAt: NOW.toISOString(),
      status: { type: "ok" },
      meters: [
        {
          id: "balance",
          label: "Balance",
          kind: { type: "balance", value: 5, unit: "USD" },
          scope: { type: "overall" },
        },
      ],
    });
    jest.spyOn(repos.snapshots, "recentMeterSamples").mockResolvedValue({});
    expect((await loadView(repos, "a", NOW))?.burnStats).toEqual({});
  });
});
