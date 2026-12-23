import { CredentialManager } from "@/authkit/refresh";
import { CredentialStore, memoryKv } from "@/authkit/secure";
import { EARLY_RESET_KEY } from "@/alerts/early-reset";
import type { UsageSnapshot } from "@/core/types";
import { migrate } from "@/db/migrations";
import { createRepos } from "@/db/repos";
import * as providerService from "@/providers/service";
import { getRelayMeta, setRelayMeta } from "@/providers/relay/meta";
import {
  resetCoordinatorForTests,
  runAccountRefreshCycle,
} from "@/refresh/coordinator";
import { refreshAccount, type RefreshDeps } from "@/refresh/refresh-account";
import { fakeFetch, NOW } from "@/test-utils/fetch";
import { memoryDriver } from "@/test-utils/sqlite";

async function setup(providerId = "poe") {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  await repos.accounts.create({
    id: "a",
    providerId,
    label: "A",
    authMethod: "apiKey",
    createdAt: 1,
  });
  const store = new CredentialStore(memoryKv());
  await store.save("a", { type: "apiKey", key: "k" });
  const f = fakeFetch({
    "https://api.poe.com/usage/current_balance": {
      json: { current_point_balance: 5 },
    },
  });
  const deps: RefreshDeps = {
    repos,
    creds: new CredentialManager(store),
    fetch: f.fetch,
    now: () => NOW,
  };
  return { db, repos, store, deps, f };
}

describe("refresh boundary contracts", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    resetCoordinatorForTests();
  });

  it("rejects stored credentials that do not match the provider and leaves them intact", async () => {
    const s = await setup();
    await s.store.save("a", { type: "session", cookies: { sid: "legacy" } });
    expect(await refreshAccount(s.deps, "a")).toMatchObject({
      type: "failed",
      kind: "invalid-credential",
    });
    expect(s.f.calls).toEqual([]);
    expect(await s.store.load("a")).toEqual({
      type: "session",
      cookies: { sid: "legacy" },
    });
  });

  it("continues to skip read-only cookie accounts and tolerates legacy partial health metadata", async () => {
    const s = await setup();
    await s.repos.accounts.updateAuth("a", "webviewSession");
    expect(await refreshAccount(s.deps, "a")).toEqual({
      type: "skipped",
      reason: "legacy-account",
    });
    await s.repos.accounts.updateAuth("a", "apiKey");
    await s.db.run(
      "INSERT INTO account_health(account_id, failures, retry_after_at) VALUES (?, ?, ?)",
      ["a", 0, NOW.getTime() - 1],
    );
    expect((await refreshAccount(s.deps, "a")).type).toBe("ok");
  });

  it.each([false, true])(
    "preserves optional relay diagnostics when adapters do not publish them: prior=%s",
    async (prior) => {
      const s = await setup("relay");
      const snapshot: UsageSnapshot = {
        providerId: "relay",
        accountId: "a",
        fetchedAt: NOW.toISOString(),
        meters: [],
        status: { type: "ok" },
      };
      if (prior)
        await setRelayMeta(s.repos, "a", {
          type: "new-api",
          version: "1.0",
          checkedAt: 1,
        });
      jest
        .spyOn(providerService, "pluginFor")
        .mockReturnValue({ id: "relay", fetchUsage: async () => snapshot });
      expect((await refreshAccount(s.deps, "a")).type).toBe("ok");
      expect(await getRelayMeta(s.repos, "a")).toEqual(
        prior
          ? { type: "new-api", version: "1.0", checkedAt: NOW.getTime() }
          : { checkedAt: NOW.getTime() },
      );
    },
  );

  it("defaults single-account options and replaces malformed early-reset state", async () => {
    const s = await setup();
    await s.repos.settings.setJson(EARLY_RESET_KEY, null);
    const notifier = {
      permission: async () => "granted" as const,
      scheduled: async () => [],
      send: async () => undefined,
      cancel: async () => undefined,
    };
    expect(
      (await runAccountRefreshCycle({ ...s.deps, notifier }, "a")).type,
    ).toBe("ok");
    expect(await s.repos.settings.getJson(EARLY_RESET_KEY, null)).toEqual({});
  });
});
