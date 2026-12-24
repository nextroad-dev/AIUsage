import { DatabaseSync } from "node:sqlite";

import type { SqlDriver, SqlValue } from "@/db/driver";
import { serializeDriver } from "@/db/serialized-driver";

/** In-memory SqlDriver on Node's built-in SQLite, for tests only. */
export function memoryDriver(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  return serializeDriver({
    exec: async (sql) => {
      db.exec(sql);
    },
    run: async (sql, params: SqlValue[] = []) => {
      const r = db.prepare(sql).run(...params);
      return {
        changes: Number(r.changes),
        lastInsertRowId: Number(r.lastInsertRowid),
      };
    },
    all: async <T>(sql: string, params: SqlValue[] = []) =>
      db.prepare(sql).all(...params) as unknown as T[],
    first: async <T>(sql: string, params: SqlValue[] = []) =>
      (db.prepare(sql).get(...params) as unknown as T | undefined) ?? null,
  });
}
