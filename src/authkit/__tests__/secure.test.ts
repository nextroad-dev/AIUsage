import { ChunkedStore, CredentialStore, memoryKv, CHUNK_CHARS } from '@/authkit/secure';
import type { Credential } from '@/core/types';

describe('ChunkedStore', () => {
  it('round-trips values of any size and keeps every chunk under the keychain limit', async () => {
    const kv = memoryKv();
    const store = new ChunkedStore(kv);
    const big = 'é'.repeat(5000) + '漢'.repeat(2000); // multi-byte characters
    await store.set('k', big);
    expect(await store.get('k')).toBe(big);
    for (const v of Object.values(kv.dump())) {
      expect(new TextEncoder().encode(v).length).toBeLessThanOrEqual(2000);
    }
    expect(CHUNK_CHARS * 3).toBeLessThan(2048);
  });

  it('handles empty values and missing keys', async () => {
    const store = new ChunkedStore(memoryKv());
    await store.set('e', '');
    expect(await store.get('e')).toBe('');
    expect(await store.get('nope')).toBeNull();
  });

  it('removes stale chunks when a value shrinks and on delete', async () => {
    const kv = memoryKv();
    const store = new ChunkedStore(kv, 10);
    await store.set('k', 'x'.repeat(95)); // 10 chunks + meta
    await store.set('k', 'y'.repeat(15)); // 2 chunks + meta
    expect(Object.keys(kv.dump()).sort()).toEqual(['k.g2.0', 'k.g2.1', 'k.meta']);
    await store.delete('k');
    expect(kv.dump()).toEqual({});
  });

  it('keeps the meta until every chunk is gone, so an interrupted delete can be retried', async () => {
    const kv = memoryKv();
    const store = new ChunkedStore(kv, 10);
    await store.set('k', 'x'.repeat(35)); // 4 chunks + meta
    let deletes = 0;
    const flaky = new ChunkedStore(
      {
        ...kv,
        delete: async (k) => {
          if (++deletes === 3) throw new Error('interrupted');
          await kv.delete(k);
        },
      },
      10,
    );
    await expect(flaky.delete('k')).rejects.toThrow('interrupted');
    expect(kv.dump()['k.meta']).toBeDefined();
    await store.delete('k');
    expect(kv.dump()).toEqual({});
  });

  it('sweeps chunks left past the meta count', async () => {
    const kv = memoryKv();
    const store = new ChunkedStore(kv, 10);
    await kv.set('k.meta', JSON.stringify({ n: 2 })); // legacy interrupted shrink
    await kv.set('k.0', 'x'.repeat(10));
    await kv.set('k.1', 'x'.repeat(5));
    await kv.set('k.2', 'orphan'); // interrupted shrink
    await kv.set('k.3', 'orphan');
    await store.delete('k');
    expect(kv.dump()).toEqual({});
    await kv.set('j.0', 'never got a meta'); // interrupted first write
    await store.delete('j');
    expect(kv.dump()).toEqual({});
  });

  it('treats a torn write (missing chunk) as missing', async () => {
    const kv = memoryKv();
    const store = new ChunkedStore(kv, 10);
    await store.set('k', 'z'.repeat(35));
    await kv.delete('k.g1.2');
    expect(await store.get('k')).toBeNull();
  });

  it('reads empty legacy values and upgrades them to a generation', async () => {
    const kv = memoryKv();
    await kv.set('k.meta', '{"n":0}');
    const store = new ChunkedStore(kv);
    expect(await store.get('k')).toBe('');
    await store.set('k', 'upgraded');
    expect(await store.get('k')).toBe('upgraded');
    expect(JSON.parse(kv.dump()['k.meta']).generation).toBe(1);
  });

  it.each([false, true])('preserves the old value at every failed write boundary (legacy=%s)', async (legacy) => {
    for (let failAt = 1; failAt <= 6; failAt++) {
      const kv = memoryKv();
      if (legacy) {
        await kv.set('k.0', 'old secret');
        await kv.set('k.meta', JSON.stringify({ n: 1 }));
      } else {
        await new ChunkedStore(kv, 10).set('k', 'old secret');
      }
      let writes = 0;
      const flaky = new ChunkedStore({
        ...kv,
        set: async (key, value) => {
          if (++writes === failAt) throw new Error('power loss');
          await kv.set(key, value);
        },
      }, 10);
      await expect(flaky.set('k', 'new secret'.repeat(4))).rejects.toThrow('power loss');
      const restarted = new ChunkedStore(kv, 10);
      expect(await restarted.get('k')).toBe('old secret');
      await restarted.set('k', 'recovered');
      expect(await restarted.get('k')).toBe('recovered');
      expect(Object.keys(kv.dump())).toHaveLength(2);
    }
  });

  it('recovers an interrupted first write without exposing uncommitted chunks', async () => {
    const kv = memoryKv();
    const flaky = new ChunkedStore({
      ...kv,
      set: async (key, value) => {
        if (key === 'k.g1.1') throw new Error('power loss');
        await kv.set(key, value);
      },
    }, 10);
    await expect(flaky.set('k', 'secret'.repeat(5))).rejects.toThrow('power loss');
    const restarted = new ChunkedStore(kv, 10);
    expect(await restarted.get('k')).toBeNull();
    await restarted.delete('k');
    expect(kv.dump()).toEqual({});
  });

  it('keeps a committed save successful when cleanup fails and retries cleanup on restart', async () => {
    const kv = memoryKv();
    await new ChunkedStore(kv, 10).set('k', 'old secret');
    const flaky = new ChunkedStore({
      ...kv,
      delete: async (key) => {
        if (key === 'k.g1.0') throw new Error('cleanup failed');
        await kv.delete(key);
      },
    }, 10);
    await expect(flaky.set('k', 'new secret')).resolves.toBeUndefined();
    expect(await flaky.get('k')).toBe('new secret');
    expect(kv.dump()['k.pending']).toBeDefined();
    const restarted = new ChunkedStore(kv, 10);
    await restarted.set('k', 'next secret');
    expect(await restarted.get('k')).toBe('next secret');
    expect(Object.keys(kv.dump()).sort()).toEqual(['k.g1.0', 'k.g1.1', 'k.meta']);
  });

  it('serializes concurrent writers and readers across stores sharing a backend', async () => {
    const kv = memoryKv();
    let resume!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { resume = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const backend = {
      ...kv,
      set: async (key: string, value: string) => {
        if (key === 'k.g2.0') { entered(); await held; }
        await kv.set(key, value);
      },
    };
    const first = new ChunkedStore(backend, 10);
    const second = new ChunkedStore(backend, 10);
    await first.set('k', 'old secret');
    const save = first.set('k', 'new secret'.repeat(3));
    await started;
    const read = second.get('k');
    const final = second.set('k', 'last secret');
    resume();
    await save;
    expect(await read).toBe('new secret'.repeat(3));
    await final;
    expect(await first.get('k')).toBe('last secret');
    await second.delete('k');
    expect(kv.dump()).toEqual({});
  });

  it.each(['null', '3', '{"n":0.5}', '{"n":1,"generation":3}'])(
    'treats invalid generation metadata as missing: %s', async (raw) => {
      const kv = memoryKv();
      await kv.set('k.meta', raw);
      expect(await new ChunkedStore(kv).get('k')).toBeNull();
    },
  );

  it.each(['{', '{}', '[]', '[null,null]', '[{"n":1},null]', '[{"n":1,"generation":1},{}]'])(
    'refuses malformed recovery journals before mutating data: %s', async (raw) => {
      const kv = memoryKv();
      const store = new ChunkedStore(kv);
      await store.set('k', 'old secret');
      await kv.set('k.pending', raw);
      const before = kv.dump();
      await expect(store.set('k', 'new secret')).rejects.toThrow('invalid credential journal');
      expect(kv.dump()).toEqual(before);
      expect(await store.get('k')).toBe('old secret');
    },
  );
});

describe('CredentialStore', () => {
  const oauth: Credential = {
    type: 'oauth',
    accessToken: 'a'.repeat(3000),
    refreshToken: 'r'.repeat(500),
    expiresAt: 123,
    accountId: 'acct',
  };

  it('saves, loads and removes credentials per account', async () => {
    const store = new CredentialStore(memoryKv());
    await store.save('acc-1', oauth);
    await store.save('acc-2', { type: 'apiKey', key: 'sk-1' });
    expect(await store.load('acc-1')).toEqual(oauth);
    expect(await store.load('acc-2')).toEqual({ type: 'apiKey', key: 'sk-1' });
    await store.remove('acc-1');
    expect(await store.load('acc-1')).toBeNull();
    expect(await store.load('acc-2')).not.toBeNull();
  });

  it('only uses keychain-safe key names and rejects odd ids', async () => {
    const kv = memoryKv();
    const store = new CredentialStore(kv);
    await store.save('3f2b-ab_c.1', { type: 'apiKey', key: 'k' });
    for (const k of Object.keys(kv.dump())) expect(k).toMatch(/^[A-Za-z0-9._-]+$/);
    await expect(store.save('bad id/../x', { type: 'apiKey', key: 'k' })).rejects.toThrow();
  });

  it('returns null for corrupted data', async () => {
    const kv = memoryKv();
    await kv.set('usage.cred.a.0', '{not json');
    await kv.set('usage.cred.a.meta', JSON.stringify({ n: 1 }));
    expect(await new CredentialStore(kv).load('a')).toBeNull();
  });
});
