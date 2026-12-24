import type { SqlDriver } from '@/db/driver';

type Connection = Omit<SqlDriver, 'transaction' | 'inTransaction'>;

/** Every connection operation shares a queue; only the scoped driver bypasses it. */
export function serializeDriver(connection: Connection): SqlDriver {
  let chain: Promise<unknown> = Promise.resolve();
  let unusable: Error | undefined;
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = chain.then(() => {
      if (unusable) throw unusable;
      return work();
    });
    chain = next.catch(() => undefined);
    return next;
  }
  return {
    exec: (sql) => enqueue(() => connection.exec(sql)),
    run: (sql, params) => enqueue(() => connection.run(sql, params)),
    all: (sql, params) => enqueue(() => connection.all(sql, params)),
    first: (sql, params) => enqueue(() => connection.first(sql, params)),
    transaction: (fn) =>
      enqueue(async () => {
        await connection.exec('BEGIN');
        let active = true;
        const executeScoped = <T>(work: () => Promise<T>): Promise<T> => {
          if (!active)
            return Promise.reject(new Error('transaction is closed'));
          return work();
        };
        const tx: SqlDriver = {
          inTransaction: true,
          exec: (sql) => executeScoped(() => connection.exec(sql)),
          run: (sql, params) =>
            executeScoped(() => connection.run(sql, params)),
          all: (sql, params) =>
            executeScoped(() => connection.all(sql, params)),
          first: (sql, params) =>
            executeScoped(() => connection.first(sql, params)),
          transaction: async () => {
            throw new Error('nested transaction');
          },
        };
        try {
          const out = await fn(tx);
          active = false;
          await connection.exec('COMMIT');
          return out;
        } catch (error) {
          active = false;
          try {
            await connection.exec('ROLLBACK');
          } catch (rollbackError) {
            // Unknown transaction state: never run queued SQL on this connection again.
            unusable = new AggregateError(
              [error, rollbackError],
              'Database rollback failed',
            );
            throw unusable;
          }
          throw error;
        }
      }),
  };
}
