import * as SQLite from "expo-sqlite";

import { getRepos } from "@/db";
import type { SqlDriver } from "@/db/driver";
import { openExpoDriver } from "@/db/expo-driver";
import { memoryDriver } from "@/test-utils/sqlite";

let mockDriver: SqlDriver;
let mockNative: {
  execAsync: jest.Mock;
  runAsync: jest.Mock;
  getAllAsync: jest.Mock;
  getFirstAsync: jest.Mock;
};
jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => mockNative),
}));

beforeEach(() => {
  mockDriver = memoryDriver();
  mockNative = {
    execAsync: jest.fn((...args) =>
      mockDriver.exec(...(args as Parameters<SqlDriver["exec"]>)),
    ),
    runAsync: jest.fn((...args) =>
      mockDriver.run(...(args as Parameters<SqlDriver["run"]>)),
    ),
    getAllAsync: jest.fn((...args) =>
      mockDriver.all(...(args as Parameters<SqlDriver["all"]>)),
    ),
    getFirstAsync: jest.fn((...args) =>
      mockDriver.first(...(args as Parameters<SqlDriver["first"]>)),
    ),
  };
});

describe("Expo SQL adapter", () => {
  it("opens with WAL and foreign keys, preserving SQL bindings and results", async () => {
    const db = await openExpoDriver("test.db");
    expect(SQLite.openDatabaseAsync).toHaveBeenCalledWith("test.db");
    expect(mockNative.execAsync).toHaveBeenCalledWith(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;",
    );
    await db.exec(
      "CREATE TABLE values_test (id INTEGER PRIMARY KEY, value TEXT)",
    );
    expect(
      await db.run("INSERT INTO values_test(value) VALUES (?)", ["value"]),
    ).toEqual({
      changes: 1,
      lastInsertRowId: 1,
    });
    expect(await db.all("SELECT value FROM values_test")).toEqual([
      { value: "value" },
    ]);
    expect(
      await db.all("SELECT value FROM values_test WHERE id=?", [1]),
    ).toEqual([{ value: "value" }]);
    expect(await db.first("SELECT value FROM values_test")).toEqual({
      value: "value",
    });
    expect(
      await db.first("SELECT value FROM values_test WHERE id=?", [999]),
    ).toBeNull();
    await db.run("DELETE FROM values_test");
    expect(await db.all("SELECT * FROM values_test")).toEqual([]);
  });

  it("serializes concurrent transactions and recovers after rolling back a failure", async () => {
    const db = await openExpoDriver();
    await db.exec("CREATE TABLE entries(value INTEGER)");
    const failure = new Error("transaction failed");
    const first = db.transaction(async (tx) => {
      await tx.run("INSERT INTO entries VALUES (1)");
      throw failure;
    });
    const second = db.transaction(async (tx) => {
      await tx.run("INSERT INTO entries VALUES (2)");
      return "committed";
    });
    await expect(first).rejects.toBe(failure);
    await expect(second).resolves.toBe("committed");
    expect(await db.all("SELECT value FROM entries")).toEqual([{ value: 2 }]);
  });

  it("initializes repositories once, sharing migrations and the database", async () => {
    const first = getRepos();
    expect(getRepos()).toBe(first);
    const repos = await first;
    await repos.settings.set("test", "stored");
    expect(await repos.settings.get("test")).toBe("stored");
    expect(await getRepos()).toBe(repos);
  });

  it("keeps SQL types erased at runtime", () => {
    expect(Object.keys(jest.requireActual("@/db/driver"))).toEqual([]);
  });
});

describe("memory SQL transaction contract", () => {
  it("rejects nesting, rolls back atomically, and permits a later transaction", async () => {
    const db = memoryDriver();
    await db.exec("CREATE TABLE entries(value INTEGER)");
    await expect(
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO entries VALUES (1)");
        await tx.transaction(async () => undefined);
      }),
    ).rejects.toThrow("nested transaction");
    expect(await db.all("SELECT * FROM entries")).toEqual([]);
    await db.transaction(async (tx) => {
      await tx.run("INSERT INTO entries VALUES (2)");
    });
    expect(await db.first("SELECT value FROM entries")).toEqual({ value: 2 });
    const error = new Error("synchronous callback failure");
    await expect(
      db.transaction(() => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});
