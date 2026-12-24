/** Minimal async SQL surface so repositories run on expo-sqlite in the app and node:sqlite in tests. */
export type SqlValue = string | number | null;

export interface SqlDriver {
  /** True only on the callback's scoped driver. Do not retain it after the callback. */
  readonly inTransaction?: boolean;
  exec(sql: string): Promise<void>;
  run(
    sql: string,
    params?: SqlValue[],
  ): Promise<{ changes: number; lastInsertRowId: number }>;
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  first<T>(sql: string, params?: SqlValue[]): Promise<T | null>;
  /** Use the supplied driver inside `fn`. Its transaction method rejects nesting. */
  transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T>;
}
