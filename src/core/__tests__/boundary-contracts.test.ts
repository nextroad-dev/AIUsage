import {
  AuthExpiredError,
  HttpError,
  RateLimitedError,
  TimeoutError,
} from "@/core/errors";
import { evalNum, evalString, evalTime } from "@/core/expr";
import { requestJson } from "@/core/http";
import { anchorFor, applyEdits } from "@/core/manual-setup";
import { manualMeters } from "@/core/manual";
import { remaining, visibleMeters } from "@/core/meter-utils";
import { getPath } from "@/core/path";
import { runSpec, type HttpProviderSpec } from "@/core/spec-engine";
import { toIso } from "@/core/time";
import { forecastExhaustion } from "@/core/forecast";
import { formatCountdown, meterText } from "@/core/format";
import { createTranslator } from "@/i18n";
import type { Credential, Meter } from "@/core/types";
import { ctxWith, fakeFetch, NOW } from "@/test-utils/fetch";

describe("boundary contracts", () => {
  it("retains explicit error messages and HTTP status details", () => {
    expect(new AuthExpiredError().message).toBe(
      "credential expired or rejected",
    );
    expect(new RateLimitedError(20, "slow down")).toMatchObject({
      message: "slow down",
      retryAfterMs: 20,
    });
    expect(new RateLimitedError().message).toBe("rate limited");
    expect(new TimeoutError("deadline elapsed").message).toBe(
      "deadline elapsed",
    );
    expect(new TimeoutError().name).toBe("TimeoutError");
    expect(new HttpError(502, "upstream").message).toBe("upstream");
  });

  it("evaluates nested arithmetic and rejects non-finite values and invalid dates", () => {
    const scope = { root: {}, item: { bad: Infinity } };
    expect(evalString({ add: [1, 2] }, scope)).toBeUndefined();
    expect(evalTime({ add: [1_790_000_000, 1] }, scope)).toBe(
      toIso(1_790_000_001),
    );
    expect(evalNum("bad", scope)).toBeUndefined();
    expect(evalNum({ add: [2, 3] }, scope)).toBe(5);
    expect(evalNum({ mul: [2, 3] }, scope)).toBe(6);
    expect(evalNum({ div: [6, 3] }, scope)).toBe(2);
    expect(getPath(scope.item, "[]")).toBe(scope.item);
    expect(toIso(Number.MAX_VALUE)).toBeUndefined();
  });

  it("accepts a caller translator for meter text and countdown labels", () => {
    const t = createTranslator("zh");
    const meter: Meter = {
      id: "weekly",
      label: "Weekly",
      kind: { type: "percent", used: 50 },
      scope: { type: "overall" },
    };
    expect(meterText(meter, t).secondary).toBe(t("used"));
    expect(meterText(meter).primary).toBe("50%");
    expect(formatCountdown("1d 2h 3m", t)).toBe(
      `${t("{n}d", { n: 1 })} ${t("{n}h", { n: 2 })} ${t("{n}m", { n: 3 })}`,
    );
    expect(formatCountdown("1h")).toBe("1h");
  });

  it("defaults weekly reset to today and keeps manual plan and meter defaults during edits", () => {
    expect(anchorFor({ type: "weekly" }, {}, NOW)).toBe(
      new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate()).toISOString(),
    );
    const config = {
      planName: "Work",
      meters: [
        {
          id: "amount",
          label: "Credits",
          window: { type: "daily" as const },
          anchor: NOW.toISOString(),
          unit: "credits",
          limit: 10,
          model: "model-a",
        },
        {
          id: "percent",
          label: "Window",
          window: { type: "daily" as const },
          anchor: NOW.toISOString(),
          unit: "%",
          percent: true,
        },
      ],
    };
    expect(applyEdits(config, {}).meters.map((m) => m.limit)).toEqual([
      10, 100,
    ]);
    expect(
      applyEdits(config, { planName: "  ", limits: { amount: 20 } }),
    ).toMatchObject({
      planName: "Work",
      meters: [{ limit: 20 }, { limit: 100 }],
    });
    expect(manualMeters(config, {}, NOW)[0].scope).toEqual({
      type: "model",
      name: "model-a",
    });
    const empty: Meter = {
      id: "credits",
      label: "Credits",
      scope: { type: "overall" },
      kind: { type: "amount", used: 0, unit: "credits" },
    };
    expect(remaining(empty)).toBeUndefined();
    expect(visibleMeters([empty, { ...empty, id: "other" }])).toHaveLength(2);
  });

  it("uses the global fetch default and preserves empty success responses and thrown values", async () => {
    const globalFetch = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 204,
      text: async () => "",
    } as Response);
    try {
      await expect(requestJson("https://empty.test")).resolves.toEqual({
        status: 204,
        text: "",
        json: undefined,
      });
      expect(globalFetch).toHaveBeenCalledWith(
        "https://empty.test",
        expect.objectContaining({ method: "GET" }),
      );
      const failure = { offline: true };
      globalFetch.mockRejectedValueOnce(failure);
      await expect(requestJson("https://empty.test")).rejects.toBe(failure);
      globalFetch.mockImplementationOnce(() => {
        throw failure;
      });
      await expect(requestJson("https://empty.test")).rejects.toBe(failure);
    } finally {
      globalFetch.mockRestore();
    }
  });

  it("does not forecast a rate from an invalid negative historic quota", () => {
    const now = NOW.getTime();
    const meter: Meter = {
      id: "weekly",
      label: "Weekly",
      scope: { type: "overall" },
      kind: { type: "percent", used: 0 },
      resetsAt: new Date(now + 100 * 3_600_000).toISOString(),
    };
    expect(
      forecastExhaustion(
        meter,
        [{ at: now - 48 * 3_600_000, used: -0.1 }],
        now,
      ),
    ).toBeUndefined();
  });

  it.each<Credential>([
    { type: "apiKey", key: "" },
    { type: "session", cookies: {} },
    { type: "session" },
  ])(
    "omits authentication when the required credential data is absent: %j",
    async (credential) => {
      for (const auth of [
        { type: "bearer" },
        { type: "cookie", names: ["sid"] },
      ] as HttpProviderSpec["auth"][]) {
        const f = fakeFetch({ "https://spec.test/{unknown}": { json: {} } });
        const spec: HttpProviderSpec = {
          id: "edge",
          auth,
          requests: [{ name: "r", url: "https://spec.test/{unknown}" }],
          meters: [
            { id: "percent", label: "Percent", from: "r", kind: "percent" },
            { id: "amount", label: "Amount", from: "r", kind: "amount" },
            { id: "balance", label: "Balance", from: "r", kind: "balance" },
          ],
        };
        expect(
          (await runSpec(spec, "a", credential, ctxWith(f.fetch))).status,
        ).toEqual({
          type: "unsupported",
        });
        expect(f.calls[0].headers.Authorization).toBeUndefined();
        expect(f.calls[0].headers.Cookie).toBeUndefined();
      }
    },
  );

  it("keeps domain interfaces free of runtime values", () => {
    expect(Object.keys(jest.requireActual("@/core/types"))).toEqual([]);
  });

  it("maps optional array filters, dynamic identities, model scopes and renewal timestamps", async () => {
    const response = {
      reset: 1_790_000_000,
      seconds: 60,
      model: "opus",
      items: [
        { code: "known", used: 1 },
        { code: "new", used: 2 },
      ],
    };
    const f = fakeFetch({ "https://spec.test/r": { json: response } });
    const spec: HttpProviderSpec = {
      id: "array",
      auth: { type: "bearer" },
      requests: [{ name: "r", url: "https://spec.test/r" }],
      renewsAt: { from: "r", path: "reset" },
      meters: [
        {
          id: "missing",
          label: "Missing",
          kind: "percent",
          from: "r",
          each: { path: "missing" },
          percent: "used",
        },
        {
          id: "base",
          label: "Base",
          kind: "amount",
          from: "r",
          each: { path: "items" },
          idBy: {
            field: "code",
            map: { known: "known" },
            labels: { known: "Known quota" },
            fallbackId: "other-{v}",
          },
          used: "used",
          model: "static",
          resetsInSeconds: "$root.seconds",
        },
        {
          id: "model",
          label: "Model",
          kind: "balance",
          from: "r",
          value: 2,
          modelFrom: "model",
        },
      ],
    };
    const snapshot = await runSpec(
      spec,
      "a",
      { type: "apiKey", key: "k" },
      ctxWith(f.fetch),
    );
    expect(snapshot.renewsAt).toBe(toIso(response.reset));
    expect(snapshot.meters.map((m) => [m.id, m.label, m.scope])).toEqual([
      ["known", "Known quota", { type: "model", name: "static" }],
      ["other-new", "Base", { type: "model", name: "static" }],
      ["model", "Model", { type: "model", name: "opus" }],
    ]);
    expect(snapshot.meters[0].resetsAt).toBe(
      new Date(NOW.getTime() + 60_000).toISOString(),
    );
    expect(
      (
        await runSpec(
          { ...spec, renewsAt: { from: "missing", path: "reset" } },
          "a",
          { type: "apiKey", key: "k" },
          ctxWith(f.fetch),
        )
      ).renewsAt,
    ).toBeUndefined();
  });
});
