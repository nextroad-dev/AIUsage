import { AccountService } from "@/authkit/account-service";
import { CredentialStore, memoryKv } from "@/authkit/secure";
import {
  BACKUP_PAYLOAD_SCHEMA,
  restoreBackupPayload,
  type BackupAccountV1,
  type BackupPayloadV1,
} from "@/backup/archive";
import { migrate } from "@/db/migrations";
import { createRepos } from "@/db/repos";
import { memoryDriver } from "@/test-utils/sqlite";

const entry = (id: string): BackupAccountV1 => ({
  id,
  providerId: "openrouter",
  authMethod: "apiKey",
  label: `Restored ${id}`,
  createdAt: 10,
  sortOrder: 7,
  credential: { type: "apiKey", key: `new-${id}` },
  favorite: true,
  price: { amount: 10, currency: "USD" },
  alertRules: [
    {
      id: `rule-${id}`,
      meterId: "credits",
      kind: "usage-over",
      threshold: 0.9,
      enabled: true,
    },
  ],
});
const payload = (accounts = [entry("a"), entry("new")]): BackupPayloadV1 => ({
  schema: BACKUP_PAYLOAD_SCHEMA,
  version: 1,
  exportedAt: "2026-12-24T00:00:00Z",
  includesCredentials: true,
  accounts,
  settings: { meterDisplay: "remaining" },
});

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const credentials = new CredentialStore(memoryKv());
  for (const account of [
    entry("a"),
    {
      ...entry("manual"),
      authMethod: "manual" as const,
      manual: { meters: [] },
    },
    { ...entry("web"), authMethod: "webviewSession" as const },
  ]) {
    await repos.accounts.create(account);
    await credentials.save(account.id, {
      type: "apiKey",
      key: `old-${account.id}`,
    });
    await repos.health.recordSuccess(account.id, 123);
    await repos.manual.set(account.id, "credits", 4, "2026-12-20T00:00:00Z");
    await repos.snapshots.save({
      accountId: account.id,
      providerId: account.providerId,
      fetchedAt: "2026-12-20T00:00:00Z",
      status: { type: "ok" },
      meters: [
        {
          id: "credits",
          label: "Credits",
          scope: { type: "overall" },
          kind: { type: "percent", used: 42 },
        },
      ],
    });
    await repos.alerts.upsertRule({
      ...account.alertRules![0],
      accountId: account.id,
    });
    await repos.alerts.markFired(`rule-${account.id}`, "old-cycle", 100);
    await repos.settings.setJson(`favorite:${account.id}`, true);
  }
  await repos.settings.setJson("meter-display", "used");
  await repos.settings.setJson("prices", { a: { amount: 2, currency: "USD" } });
  const accounts = new AccountService(repos, credentials);
  const dump = async () => ({
    sql: await Promise.all(
      [
        "accounts",
        "snapshots",
        "meter_samples",
        "manual_state",
        "alert_rules",
        "alert_state",
        "account_health",
        "settings",
      ].map((table) => db.all(`SELECT * FROM ${table} ORDER BY rowid`)),
    ),
    credentials: await Promise.all(
      ["a", "manual", "web", "new"].map((id) => credentials.load(id)),
    ),
  });
  return { db, repos, credentials, accounts, dump };
}

afterEach(() => jest.restoreAllMocks());

it.each([
  { providerId: "unknown-provider" },
  { authMethod: "manual" as const },
  { credential: { type: "oauth" as const, accessToken: "wrong-type" } },
  { label: 42 },
  { id: "a" },
])(
  "validates even the last entry before touching any local data: %p",
  async (invalid) => {
    const s = await setup();
    const before = await s.dump();
    const save = jest.spyOn(s.credentials, "save");
    const remove = jest.spyOn(s.credentials, "remove");
    await expect(
      restoreBackupPayload(
        s,
        payload([
          entry("a"),
          { ...entry("new"), ...invalid } as BackupAccountV1,
        ]),
        "replace",
      ),
    ).rejects.toThrow();
    expect(await s.dump()).toEqual(before);
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  },
);

it.each([
  "delete",
  "insert",
  "metadata",
  "settings",
  "commit",
  "load",
  "save",
  "remove",
])(
  "rolls back all SQL and credentials after injected %s failure",
  async (point) => {
    const s = await setup();
    const before = await s.dump();
    const failure = new Error(`injected ${point}`);
    const original = s.repos.transaction.bind(s.repos);
    jest.spyOn(s.repos, "transaction").mockImplementation((fn) =>
      original(async (tx) => {
        if (point === "delete")
          jest.spyOn(tx.accounts, "remove").mockRejectedValueOnce(failure);
        if (point === "insert")
          jest.spyOn(tx.accounts, "create").mockRejectedValueOnce(failure);
        if (point === "metadata")
          jest.spyOn(tx.settings, "set").mockRejectedValueOnce(failure);
        if (point === "settings") {
          const set = tx.settings.set.bind(tx.settings);
          jest
            .spyOn(tx.settings, "set")
            .mockImplementation((key, value) =>
              key === "meter-display"
                ? Promise.reject(failure)
                : set(key, value),
            );
        }
        const result = await fn(tx);
        if (point === "commit") throw failure;
        return result;
      }),
    );
    if (point === "load")
      jest.spyOn(s.credentials, "load").mockRejectedValueOnce(failure);
    if (point === "save")
      jest.spyOn(s.credentials, "save").mockRejectedValueOnce(failure);
    if (point === "remove")
      jest.spyOn(s.credentials, "remove").mockRejectedValueOnce(failure);
    await expect(restoreBackupPayload(s, payload(), "replace")).rejects.toBe(
      failure,
    );
    expect(await s.dump()).toEqual(before);
    expect((await s.repos.accounts.list()).map((a) => a.id)).toEqual([
      "a",
      "manual",
      "web",
    ]);
  },
);

it("rolls back removal of an absent imported credential after a later SQL failure", async () => {
  const s = await setup();
  const before = await s.dump();
  const original = s.repos.transaction.bind(s.repos);
  jest.spyOn(s.repos, "transaction").mockImplementation((fn) =>
    original(async (tx) => {
      jest
        .spyOn(tx.settings, "set")
        .mockRejectedValueOnce(new Error("metadata failed"));
      return fn(tx);
    }),
  );
  await expect(
    restoreBackupPayload(
      s,
      { ...payload([entry("new")]), includesCredentials: false },
      "replace",
    ),
  ).rejects.toThrow("metadata failed");
  expect(await s.dump()).toEqual(before);
});

it("reports credential rollback failures while still attempting the remaining compensations", async () => {
  const s = await setup();
  const original = s.repos.transaction.bind(s.repos);
  jest.spyOn(s.repos, "transaction").mockImplementation((fn) =>
    original(async (tx) => {
      await fn(tx);
      jest
        .spyOn(s.credentials, "save")
        .mockRejectedValueOnce(new Error("keychain unavailable"));
      throw new Error("commit failed");
    }),
  );
  await expect(restoreBackupPayload(s, payload(), "replace")).rejects.toThrow(
    "Backup credential rollback failed",
  );
  expect(await s.repos.accounts.get("manual")).not.toBeNull();
  expect(await s.credentials.load("manual")).toEqual({
    type: "apiKey",
    key: "old-manual",
  });
  expect(await s.credentials.load("new")).toBeNull();
});

it("serializes concurrent replacements, including one that fails after staging credentials", async () => {
  const s = await setup();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const save = s.credentials.save.bind(s.credentials);
  jest
    .spyOn(s.credentials, "save")
    .mockImplementationOnce(async (id, credential) => {
      await save(id, credential);
      entered();
      await wait;
      throw new Error("staged save failure");
    });
  const first = restoreBackupPayload(s, payload(), "replace");
  const failure = expect(first).rejects.toThrow("staged save failure");
  await started;
  const second = restoreBackupPayload(s, payload([entry("new")]), "replace");
  release();
  await failure;
  expect(await second).toEqual({
    imported: 1,
    updated: 0,
    skipped: 0,
    needsSignIn: 0,
  });
  expect((await s.repos.accounts.list()).map((a) => a.id)).toEqual(["new"]);
  expect(await s.credentials.load("new")).toEqual({
    type: "apiKey",
    key: "new-new",
  });
  expect(await s.credentials.load("a")).toBeNull();
});

it("can atomically restore an empty backup", async () => {
  const s = await setup();
  await restoreBackupPayload(s, payload([]), "replace");
  expect(await s.repos.accounts.list()).toEqual([]);
});

it("aborts before mutation if another account was added while acquiring locks", async () => {
  const s = await setup();
  const list = s.repos.accounts.list.bind(s.repos.accounts);
  jest.spyOn(s.repos.accounts, "list").mockImplementationOnce(async () => {
    const before = await list();
    await s.accounts.add(entry("concurrent"), {
      type: "apiKey",
      key: "concurrent-key",
    });
    return before;
  });
  await expect(restoreBackupPayload(s, payload(), "replace")).rejects.toThrow(
    "Accounts changed during backup restore",
  );
  expect((await s.repos.accounts.list()).map((account) => account.id)).toEqual([
    "a",
    "manual",
    "web",
    "concurrent",
  ]);
  expect(await s.credentials.load("concurrent")).toEqual({
    type: "apiKey",
    key: "concurrent-key",
  });
  expect(await s.credentials.load("a")).toEqual({
    type: "apiKey",
    key: "old-a",
  });
});
