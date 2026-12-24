import * as SQLite from 'expo-sqlite';

import type { SqlDriver, SqlValue } from '@/db/driver';
import { serializeDriver } from '@/db/serialized-driver';

export async function openExpoDriver(name = 'usage.db'): Promise<SqlDriver> {
  const db = await SQLite.openDatabaseAsync(name);
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return serializeDriver({
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params: SqlValue[] = []) => {
      const r = await db.runAsync(sql, params);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    all: <T>(sql: string, params: SqlValue[] = []) =>
      db.getAllAsync<T>(sql, params),
    first: <T>(sql: string, params: SqlValue[] = []) =>
      db.getFirstAsync<T>(sql, params),
  });
}
