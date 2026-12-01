/** Serialize account refreshes and credential replacement for the lifetime of the app. */
const pending = new Map<string, Promise<void>>();

export async function withAccountLock<T>(id: string, work: () => Promise<T>): Promise<T> {
  const previous = pending.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  pending.set(id, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (pending.get(id) === current) pending.delete(id);
  }
}
