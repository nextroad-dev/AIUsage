import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { RateLimitedError } from '@/core/errors';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { createContext, inspectProvider, probe, refreshBilling } from '@/providers/relay/inspect';
import { refreshAccount } from '@/refresh/refresh-account';
import { fakeFetch, NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

const baseUrl = 'https://relay.test';

describe('relay transient billing failures', () => {
  it.each([undefined, 'sub2api'])(
    'backs off on network failures and preserves the last snapshot (adapter=%s)',
    async (adapter) => {
      const db = memoryDriver();
      await migrate(db);
      const repos = createRepos(db);
      await repos.accounts.create({
        id: 'relay-network', providerId: 'relay', label: 'Relay', authMethod: 'apiKey', createdAt: 1,
      });
      const store = new CredentialStore(memoryKv());
      await store.save('relay-network', { type: 'apiKey', key: 'key', baseUrl, adapter });
      let now = NOW.getTime();
      const deps = {
        repos,
        creds: new CredentialManager(store),
        fetch: fakeFetch({ [`${baseUrl}/v1/usage`]: { json: { remaining: 10 } } }).fetch,
        now: () => new Date(now),
      };
      expect(await refreshAccount(deps, 'relay-network')).toMatchObject({ type: 'ok' });
      const previous = await repos.snapshots.latest('relay-network', 'relay');
      now += 120_000;
      const failingFetch = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
      deps.fetch = failingFetch;

      expect(await refreshAccount(deps, 'relay-network')).toMatchObject({
        type: 'failed', kind: 'network',
      });
      expect(await repos.health.get('relay-network')).toMatchObject({
        failures: 1, statusType: 'stale', lastSuccessAt: NOW.getTime(),
      });
      expect(await repos.snapshots.latest('relay-network', 'relay')).toEqual(previous);
      const calls = failingFetch.mock.calls.length;
      expect(await refreshAccount(deps, 'relay-network')).toEqual({
        type: 'skipped', reason: 'rate-limited',
      });
      expect(failingFetch).toHaveBeenCalledTimes(calls);
    },
  );

  it.each([undefined, 'sub2api'])(
    'honors Retry-After on billing 429s (adapter=%s)',
    async (adapter) => {
      const fetch = jest.fn().mockImplementation(async (url) => {
        if (String(url).endsWith('/v1/usage')) {
          return new Response('', { status: 429, headers: { 'Retry-After': '120' } });
        }
        if (String(url).endsWith('/api/usage/token/')) throw new TypeError('offline');
        return new Response('', { status: 404 });
      });
      await expect(refreshBilling({ baseUrl, apiKey: 'key', adapter, fetch })).rejects.toMatchObject({
        name: 'RateLimitedError', retryAfterMs: 120_000,
      });
      if (adapter) expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('retains rate-limit status even when the response body cannot be read', async () => {
    const text = jest.fn().mockRejectedValue(new Error('stream closed'));
    const fetch = jest.fn().mockResolvedValue({
      status: 429, headers: new Headers(), text,
    });
    const response = await probe(createContext(baseUrl, 'key', fetch), '/v1/usage', true);
    expect(response).toEqual({ status: 429, retryAfterMs: undefined });
    expect(text).not.toHaveBeenCalled();
    await expect(refreshBilling({
      baseUrl, apiKey: 'key', adapter: 'sub2api', fetch,
    })).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('records billing throttling as retryable and respects Retry-After on a forced refresh', async () => {
    const db = memoryDriver();
    await migrate(db);
    const repos = createRepos(db);
    await repos.accounts.create({
      id: 'relay-limit', providerId: 'relay', label: 'Relay', authMethod: 'apiKey', createdAt: 1,
    });
    const store = new CredentialStore(memoryKv());
    await store.save('relay-limit', {
      type: 'apiKey', key: 'key', baseUrl, adapter: 'sub2api',
    });
    const fetch = jest.fn().mockImplementation(async () =>
      new Response('', { status: 429, headers: { 'Retry-After': '180' } }),
    );
    const deps = {
      repos, creds: new CredentialManager(store), fetch, now: () => NOW,
    };
    expect(await refreshAccount(deps, 'relay-limit')).toMatchObject({
      type: 'failed', kind: 'rate-limited', retryAfterAt: NOW.getTime() + 180_000,
    });
    expect(await repos.health.get('relay-limit')).toMatchObject({
      statusType: 'stale', failures: 1, retryAfterAt: NOW.getTime() + 180_000,
    });
    expect(await refreshAccount(deps, 'relay-limit', { force: true })).toEqual({
      type: 'skipped', reason: 'rate-limited', retryAfterAt: NOW.getTime() + 180_000,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['network', 'rate-limit'])(
    'keeps unsupported billing conclusive when only diagnostics fail: %s',
    async (failure) => {
      const fetch = jest.fn().mockImplementation(async (url) => {
        const path = String(url).replace(baseUrl, '');
        if (['/', '/v1/models', '/api/status', '/api/v1/settings/public'].includes(path)) {
          if (failure === 'network') throw new TypeError('diagnostics offline');
          return new Response('', { status: 429 });
        }
        return new Response('', { status: 404 });
      });
      await expect(inspectProvider({ baseUrl, apiKey: 'key', fetch })).resolves.toMatchObject({
        billing: { supported: false }, adapter: 'unknown',
      });
    },
  );

  it('keeps usable billing even when another billing candidate is temporarily unavailable', async () => {
    const fetch = jest.fn().mockImplementation(async (url) => {
      const path = String(url).replace(baseUrl, '');
      if (path === '/key/info') return new Response('', { status: 429 });
      if (path === '/v1/usage') return new Response(JSON.stringify({ remaining: 5 }));
      return new Response('', { status: 404 });
    });
    await expect(inspectProvider({ baseUrl, apiKey: 'key', fetch })).resolves.toMatchObject({
      billing: { supported: true, remaining: 5 }, adapter: 'sub2api',
    });
  });
});
