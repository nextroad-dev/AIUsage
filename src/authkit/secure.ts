import type { Credential } from '@/core/types';

/** Raw key/value backend (iOS Keychain in the app, a Map in tests). */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export function memoryKv(): KeyValueStore & { dump(): Record<string, string> } {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

/**
 * Keychain items historically fail above ~2048 bytes, and OAuth tokens or cookie bundles can
 * exceed that. Values are split into chunks of at most CHUNK_CHARS characters (<= 3 bytes each in
 * UTF-8 => under 1.8 KB). New values use a separate generation and become visible with one
 * atomic `<key>.meta` pointer write. A journal keeps interrupted writes/cleanup discoverable.
 */
export const CHUNK_CHARS = 600;

type ChunkMeta = { n: number; generation?: 1 | 2 };
type PendingWrite = [ChunkMeta, ChunkMeta | null];
const queues = new WeakMap<KeyValueStore, Map<string, Promise<unknown>>>();

function chunkMeta(value: unknown): ChunkMeta | null {
  if (typeof value !== 'object' || value === null) return null;
  const { n, generation } = value as Partial<ChunkMeta>;
  if (!Number.isSafeInteger(n) || n! < 0) return null;
  if (generation !== undefined && generation !== 1 && generation !== 2)
    return null;
  return { n: n!, generation };
}

export class ChunkedStore implements KeyValueStore {
  constructor(
    private kv: KeyValueStore,
    private chunkChars = CHUNK_CHARS,
  ) {}

  set(key: string, value: string): Promise<void> {
    return this.exclusive(key, async () => {
      const previous = await this.readMeta(key);
      await this.recover(key, previous);
      const chunks: string[] = [];
      for (let i = 0; i < value.length; i += this.chunkChars)
        chunks.push(value.slice(i, i + this.chunkChars));
      if (chunks.length === 0) chunks.push('');
      const next: ChunkMeta = {
        n: chunks.length,
        generation: previous?.generation === 1 ? 2 : 1,
      };
      await this.kv.set(`${key}.pending`, JSON.stringify([next, previous]));
      for (let i = 0; i < chunks.length; i++)
        await this.kv.set(this.chunkKey(key, next, i), chunks[i]);
      await this.kv.set(`${key}.meta`, JSON.stringify(next));
      // Once the pointer commits, cleanup failure must not report the committed save as failed.
      // The journal remains so the next mutation can finish cleanup, including after a restart.
      await this.recover(key, next).catch(() => {});
    });
  }

  get(key: string): Promise<string | null> {
    return this.exclusive(key, async () => {
      const meta = await this.readMeta(key);
      if (meta === null) return null;
      let out = '';
      for (let i = 0; i < meta.n; i++) {
        const part = await this.kv.get(this.chunkKey(key, meta, i));
        if (part === null) return null;
        out += part;
      }
      return out;
    });
  }

  /**
   * Keep metadata until cleanup finishes, so an interrupted delete can be retried. Legacy
   * chunks past their count (an interrupted old-format shrink/first write) are swept too.
   */
  delete(key: string): Promise<void> {
    return this.exclusive(key, async () => {
      const meta = await this.readMeta(key);
      await this.recover(key, meta);
      await this.removeChunks(key, meta ?? { n: 0 });
      // Old-format abandoned writes may coexist with a new-format value.
      if (meta?.generation !== undefined)
        await this.removeChunks(key, { n: 0 });
      await this.kv.delete(`${key}.meta`);
    });
  }

  private chunkKey(key: string, meta: ChunkMeta, i: number): string {
    return meta.generation === undefined
      ? `${key}.${i}`
      : `${key}.g${meta.generation}.${i}`;
  }

  private async removeChunks(key: string, meta: ChunkMeta): Promise<void> {
    for (
      let i = meta.n;
      (await this.kv.get(this.chunkKey(key, meta, i))) !== null;
      i++
    )
      await this.kv.delete(this.chunkKey(key, meta, i));
    for (let i = 0; i < meta.n; i++)
      await this.kv.delete(this.chunkKey(key, meta, i));
  }

  private async recover(key: string, current: ChunkMeta | null): Promise<void> {
    const raw = await this.kv.get(`${key}.pending`);
    if (raw === null) return;
    let pending: PendingWrite;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed) || parsed.length !== 2)
        throw new Error('invalid journal');
      const next = chunkMeta(parsed[0]);
      const previous = chunkMeta(parsed[1]);
      if (
        next === null ||
        next.generation === undefined ||
        (parsed[1] !== null && previous === null)
      )
        throw new Error('invalid journal');
      pending = [next, previous];
    } catch {
      throw new Error('invalid credential journal');
    }
    for (const meta of pending) {
      if (
        meta !== null &&
        (current === null || meta.generation !== current.generation)
      )
        await this.removeChunks(key, meta);
    }
    await this.kv.delete(`${key}.pending`);
  }

  private exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let queue = queues.get(this.kv);
    if (queue === undefined) queues.set(this.kv, (queue = new Map()));
    const previous = queue.get(key) ?? Promise.resolve();
    const work = previous.then(fn, fn);
    const settled = work.catch(() => {});
    queue.set(key, settled);
    void settled.then(() => {
      if (queue.get(key) === settled) queue.delete(key);
    });
    return work;
  }

  private async readMeta(key: string): Promise<ChunkMeta | null> {
    const raw = await this.kv.get(`${key}.meta`);
    if (raw === null) return null;
    try {
      return chunkMeta(JSON.parse(raw));
    } catch {
      return null;
    }
  }
}

const idOk = /^[A-Za-z0-9._-]+$/;

/** Credentials per account. Never logs values. */
export class CredentialStore {
  private chunked: ChunkedStore;
  constructor(kv: KeyValueStore) {
    this.chunked = new ChunkedStore(kv);
  }

  private key(accountId: string): string {
    if (!idOk.test(accountId)) throw new Error('invalid account id');
    return `usage.cred.${accountId}`;
  }

  async save(accountId: string, cred: Credential): Promise<void> {
    await this.chunked.set(this.key(accountId), JSON.stringify(cred));
  }

  async load(accountId: string): Promise<Credential | null> {
    const raw = await this.chunked.get(this.key(accountId));
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as Credential;
    } catch {
      return null;
    }
  }

  async remove(accountId: string): Promise<void> {
    await this.chunked.delete(this.key(accountId));
  }
}
