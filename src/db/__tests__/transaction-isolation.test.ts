import type { SqlDriver } from "@/db/driver";
import { openExpoDriver } from "@/db/expo-driver";
import { createRepos } from "@/db/repos";
import { memoryDriver } from "@/test-utils/sqlite";

let mockConnection: SqlDriver;
let mockExec: jest.Mock;
jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    execAsync: mockExec,
    runAsync: (sql: string, params: []) => mockConnection.run(sql, params),
    getAllAsync: (sql: string, params: []) => mockConnection.all(sql, params),
    getFirstAsync: (sql: string, params: []) =>
      mockConnection.first(sql, params),
  }),
}));

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockConnection = memoryDriver();
  mockExec = jest.fn((sql: string) => mockConnection.exec(sql));
});

it.each([false, true])(
  "excludes every outside SQL operation until transaction ends (rollback=%p)",
  async (rollback) => {
    const db = await openExpoDriver();
    await db.exec("CREATE TABLE entries(value INTEGER)");
    const entered = gate();
    const release = gate();
    const transaction = db.transaction(async (tx) => {
      await tx.exec("INSERT INTO entries VALUES (1)");
      expect(await tx.first("SELECT value FROM entries")).toEqual({ value: 1 });
      expect(await tx.all("SELECT value FROM entries")).toEqual([{ value: 1 }]);
      entered.resolve();
      await release.promise;
      if (rollback) throw new Error("injected rollback");
      await tx.run("INSERT INTO entries VALUES (?)", [2]);
    });
    const result = transaction.catch((error) => error);
    await entered.promise;
    let observed = false;
    const read = db.all("SELECT value FROM entries").then((rows) => {
      observed = true;
      return rows;
    });
    const first = db.first("SELECT value FROM entries");
    const write = db.run("INSERT INTO entries VALUES (3)");
    const exec = db.exec("INSERT INTO entries VALUES (4)");
    const next = db.transaction((tx) =>
      tx.run("INSERT INTO entries VALUES (5)"),
    );
    await Promise.resolve();
    expect(observed).toBe(false);
    release.resolve();
    await result;
    expect(await read).toEqual(rollback ? [] : [{ value: 1 }, { value: 2 }]);
    expect(await first).toEqual(rollback ? null : { value: 1 });
    await Promise.all([write, exec, next]);
    expect(await db.all("SELECT value FROM entries")).toEqual([
      ...(rollback ? [] : [{ value: 1 }, { value: 2 }]),
      { value: 3 },
      { value: 4 },
      { value: 5 },
    ]);
  },
);

it("rejects nested transactions after an await and invalidates escaped scoped drivers", async () => {
  const db = await openExpoDriver();
  let escaped!: SqlDriver;
  await expect(
    db.transaction(async (tx) => {
      escaped = tx;
      await tx.exec("CREATE TABLE rolled_back(value INTEGER)");
      await tx.transaction(async () => undefined);
    }),
  ).rejects.toThrow("nested transaction");
  await expect(escaped.exec("SELECT 1")).rejects.toThrow(
    "transaction is closed",
  );
  await expect(escaped.run("SELECT 1")).rejects.toThrow(
    "transaction is closed",
  );
  await expect(escaped.all("SELECT 1")).rejects.toThrow(
    "transaction is closed",
  );
  await expect(escaped.first("SELECT 1")).rejects.toThrow(
    "transaction is closed",
  );
  expect(
    await db.all("SELECT name FROM sqlite_master WHERE name='rolled_back'"),
  ).toEqual([]);
  await db.transaction(async () => undefined);
});

it.each(["BEGIN", "COMMIT"])(
  "recovers the queue after injected %s failure",
  async (statement) => {
    const db = await openExpoDriver();
    await db.exec("CREATE TABLE entries(value INTEGER)");
    mockExec.mockImplementationOnce((sql: string) => {
      if (sql === statement) return Promise.reject(new Error(statement));
      return mockConnection.exec(sql);
    });
    if (statement === "COMMIT") {
      mockExec.mockImplementationOnce(() =>
        Promise.reject(new Error(statement)),
      );
    }
    await expect(
      db.transaction((tx) => tx.run("INSERT INTO entries VALUES (1)")),
    ).rejects.toThrow(statement);
    expect(await db.all("SELECT * FROM entries")).toEqual([]);
    await db.transaction((tx) => tx.run("INSERT INTO entries VALUES (2)"));
    expect(await db.all("SELECT * FROM entries")).toEqual([{ value: 2 }]);
  },
);

it("repository transaction scopes reject explicit nesting", async () => {
  const repos = createRepos(memoryDriver());
  await expect(
    repos.transaction((tx) => tx.transaction(async () => undefined)),
  ).rejects.toThrow("nested transaction");
});

it("quarantines a connection after rollback failure, preserving both errors", async () => {
  const db = await openExpoDriver();
  const failure = new Error("transaction failed");
  const rollback = new Error("rollback failed");
  mockExec.mockImplementation((sql: string) =>
    sql === "ROLLBACK" ? Promise.reject(rollback) : mockConnection.exec(sql),
  );
  const result = db.transaction(async () => {
    throw failure;
  });
  const queued = db.first("SELECT 1");
  await expect(result).rejects.toMatchObject({ errors: [failure, rollback] });
  await expect(queued).rejects.toThrow("Database rollback failed");
  await expect(db.exec("SELECT 1")).rejects.toThrow("Database rollback failed");
  expect(mockExec).not.toHaveBeenCalledWith("SELECT 1");
});
