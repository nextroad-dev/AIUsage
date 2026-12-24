import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { setAccountPaused } from '@/data/prices';
import type { UsageSnapshot } from '@/core/types';
import { resetCoordinatorForTests, runRefreshCycle } from '@/refresh/coordinator';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { parseCustomSpecJson, setCustomSpec } from '@/providers/custom-spec';
import { getRelayMeta } from '@/providers/relay/meta';
import {
  loadSnapshot,
  refreshAccount,
  refreshAll,
  type RefreshDeps,
} from '@/refresh/refresh-account';
import { fakeFetch, NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

const POE = 'https://api.poe.com/usage/current_balance';
const OR_KEY = 'https://openrouter.ai/api/v1/key';
const OR_CREDITS = 'https://openrouter.ai/api/v1/credits';

async function setup(routes: Parameters<typeof fakeFetch>[0], clock = { t: NOW.getTime() }) {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const store = new CredentialStore(memoryKv());
  const f = fakeFetch(routes);
  const deps: RefreshDeps = {
    repos,
    creds: new CredentialManager(store),
    fetch: f.fetch,
    now: () => new Date(clock.t),
  };
  const add = async (id: string, providerId: string, key = 'k', extra: object = {}) => {
    await repos.accounts.create({
      id,
      providerId,
      label: id,
      authMethod: 'apiKey',
      createdAt: 1,
      ...extra,
    });
    await store.save(id, { type: 'apiKey', key });
  };
  return { repos, deps, add, f, clock, store };
}

describe('refreshAccount', () => {
  it('stores a snapshot and marks the account healthy', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    const r = await refreshAccount(s.deps, 'a');
    expect(r.type).toBe('ok');
    expect((await s.repos.snapshots.latest('a', 'poe'))?.meters[0].kind).toMatchObject({
      value: 500,
    });
    expect(await s.repos.health.get('a')).toMatchObject({
      failures: 0,
      statusType: 'ok',
      lastSuccessAt: NOW.getTime(),
    });
    expect(s.f.calls[0].headers.Authorization).toBe('Bearer k');
  });

  it('propagates snapshot storage failures without relabeling them as provider failures', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    const failure = new Error('snapshot storage unavailable');
    jest.spyOn(s.repos.snapshots, 'save').mockRejectedValueOnce(failure);
    const recordFailure = jest.spyOn(s.repos.health, 'recordFailure');
    await expect(refreshAccount(s.deps, 'a', { force: true })).rejects.toBe(failure);
    expect(recordFailure).not.toHaveBeenCalled();
    expect((await s.repos.snapshots.latest('a', 'poe'))?.meters[0].kind).toMatchObject({
      value: 500,
    });
    expect((await refreshAccount(s.deps, 'a', { force: true })).type).toBe('ok');
  });

  it('propagates health storage failures without recording a fabricated network failure', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    const failure = new Error('health storage unavailable');
    jest.spyOn(s.repos.health, 'recordSuccess').mockRejectedValueOnce(failure);
    const recordFailure = jest.spyOn(s.repos.health, 'recordFailure');
    await expect(refreshAccount(s.deps, 'a')).rejects.toBe(failure);
    expect(recordFailure).not.toHaveBeenCalled();
    expect(await s.repos.snapshots.latest('a', 'poe')).not.toBeNull();
  });

  it('propagates unknown credential failures but still classifies fetch TypeErrors', async () => {
    const s = await setup({});
    await s.add('a', 'poe');
    const failure = new Error('secure storage unavailable');
    jest.spyOn(s.deps.creds, 'withAuth').mockRejectedValueOnce(failure);
    const recordFailure = jest.spyOn(s.repos.health, 'recordFailure');
    await expect(refreshAccount(s.deps, 'a')).rejects.toBe(failure);
    expect(recordFailure).not.toHaveBeenCalled();
    s.deps.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await refreshAccount(s.deps, 'a')).toMatchObject({ type: 'failed', kind: 'network' });
  });

  it('propagates failed health writes and preserves the last successful snapshot', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    s.deps.fetch = fakeFetch({ [POE]: { status: 500 } }).fetch;
    const failure = new Error('failure record unavailable');
    jest.spyOn(s.repos.health, 'recordFailure').mockRejectedValueOnce(failure);
    await expect(refreshAccount(s.deps, 'a', { force: true })).rejects.toBe(failure);
    expect((await s.repos.snapshots.latest('a', 'poe'))?.meters[0].kind).toMatchObject({
      value: 500,
    });
  });

  it('keeps the last good snapshot when a later refresh fails', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    s.clock.t += 10 * 60_000;
    const f2 = fakeFetch({ [POE]: { status: 500 } });
    const r = await refreshAccount({ ...s.deps, fetch: f2.fetch }, 'a');
    expect(r).toMatchObject({ type: 'failed', kind: 'server' });
    expect((await s.repos.snapshots.latest('a', 'poe'))?.meters[0].kind).toMatchObject({
      value: 500,
    });
    expect(await s.repos.health.get('a')).toMatchObject({
      failures: 1,
      statusType: 'error',
      lastSuccessAt: NOW.getTime(),
    });
  });

  it('flags authExpired without counting a failure, and stops auto-retrying until forced', async () => {
    const s = await setup({ [POE]: { status: 401 } });
    await s.add('a', 'poe');
    expect(await refreshAccount(s.deps, 'a')).toMatchObject({
      type: 'failed',
      kind: 'invalid-credential',
    });
    expect(await s.repos.health.get('a')).toMatchObject({ failures: 0, statusType: 'authExpired' });
    s.clock.t += 60 * 60_000; // an hour later
    expect(await refreshAccount(s.deps, 'a')).toEqual({ type: 'skipped', reason: 'rate-limited' });
    expect((await refreshAccount(s.deps, 'a', { force: true })).type).toBe('failed');
    expect(s.f.calls).toHaveLength(2);
  });

  it('treats authExpired snapshots as failed logins and preserves the last successful snapshot', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 500 } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    const previous = await s.repos.snapshots.latest('a', 'poe');
    jest.spyOn(s.deps.creds, 'withAuth').mockResolvedValue({
      accountId: 'a',
      providerId: 'poe',
      fetchedAt: NOW.toISOString(),
      meters: [],
      status: { type: 'authExpired' },
    });
    const save = jest.spyOn(s.repos.snapshots, 'save');
    const success = jest.spyOn(s.repos.health, 'recordSuccess');
    const failure = new Error('injected health write failure');
    jest.spyOn(s.repos.health, 'recordFailure').mockRejectedValueOnce(failure);
    await expect(refreshAccount(s.deps, 'a', { force: true })).rejects.toBe(failure);
    expect(await s.repos.snapshots.latest('a', 'poe')).toEqual(previous);
    expect(await refreshAccount(s.deps, 'a', { force: true })).toMatchObject({
      type: 'failed',
      kind: 'invalid-credential',
    });
    expect(await s.repos.health.get('a')).toMatchObject({
      statusType: 'authExpired',
      failures: 0,
      lastSuccessAt: NOW.getTime(),
    });
    expect(await refreshAccount(s.deps, 'a')).toEqual({ type: 'skipped', reason: 'rate-limited' });
    expect(save).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });

  it('rate-limits repeated refreshes, but not forced ones', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    s.clock.t += 30_000;
    expect(await refreshAccount(s.deps, 'a')).toEqual({ type: 'skipped', reason: 'rate-limited' });
    expect((await refreshAccount(s.deps, 'a', { force: true })).type).toBe('ok');
    s.clock.t += 2 * 60_000;
    expect((await refreshAccount(s.deps, 'a')).type).toBe('ok');
  });

  it('backs off after repeated failures and honors Retry-After', async () => {
    const s = await setup({ [POE]: { status: 429, headers: { 'retry-after': '600' } } });
    await s.add('a', 'poe');
    const retryAfterAt = s.clock.t + 10 * 60_000;
    expect(await refreshAccount(s.deps, 'a')).toMatchObject({
      type: 'failed',
      kind: 'rate-limited',
      retryAfterAt,
    });
    s.clock.t += 5 * 60_000;
    expect(await refreshAccount(s.deps, 'a', { force: true })).toEqual({
      type: 'skipped',
      reason: 'rate-limited',
      retryAfterAt,
    }); // still inside Retry-After
    s.clock.t += 6 * 60_000;
    expect((await refreshAccount(s.deps, 'a', { force: true })).type).toBe('failed'); // allowed again
  });

  it('records unsupported when the response is not recognized, without counting a failure', async () => {
    const s = await setup({ [POE]: { json: { something: 'else' } } });
    await s.add('a', 'poe');
    await refreshAccount(s.deps, 'a');
    expect(await s.repos.health.get('a')).toMatchObject({ statusType: 'unsupported', failures: 0 });
    expect(await s.repos.snapshots.latest('a', 'poe')).toBeNull();
  });

  it('manual accounts and unknown accounts do not touch the network', async () => {
    const s = await setup({});
    await s.add('m', 'claude', 'k', {
      authMethod: 'manual',
      manual: { planName: 'Pro', meters: [] },
    });
    expect(await refreshAccount(s.deps, 'm')).toEqual({ type: 'manual' });
    expect(await refreshAccount(s.deps, 'ghost')).toEqual({
      type: 'skipped',
      reason: 'missing-account',
    });
    expect(s.f.calls).toHaveLength(0);
  });

  it('accounts for providers without a plugin are marked unsupported', async () => {
    const s = await setup({});
    await s.add('c', 'perplexity');
    expect(await refreshAccount(s.deps, 'c')).toMatchObject({ type: 'failed', kind: 'no-plugin' });
    expect((await s.repos.health.get('c'))?.statusType).toBe('unsupported');
  });

  it('refreshes custom-spec accounts with their stored declarative spec', async () => {
    const url = 'https://api.example.com/v1/balance';
    const s = await setup({ [url]: { json: { data: { balance: 7 } } } });
    await s.add('c', 'custom-spec');
    const parsed = parseCustomSpecJson(
      JSON.stringify({
        auth: { type: 'bearer' },
        requests: [{ name: 'balance', url }],
        meters: [
          {
            id: 'balance',
            label: 'Balance',
            kind: 'balance',
            from: 'balance',
            value: 'data.balance',
            unit: 'USD',
          },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await setCustomSpec(s.repos, 'c', parsed.spec);

    expect((await refreshAccount(s.deps, 'c')).type).toBe('ok');
    const snapshot = await s.repos.snapshots.latest('c', 'custom-spec');
    expect(snapshot?.meters[0].kind).toEqual({ type: 'balance', value: 7, unit: 'USD' });
    expect(s.f.calls[0].headers.Authorization).toBe('Bearer k');
  });

  it('records relay diagnostics after a successful relay refresh', async () => {
    const base = 'https://relay.example.com';
    const s = await setup({
      [`${base}/api/status`]: {
        json: { data: { system_name: 'Relay Site', version: 'v1.2.3', quota_per_unit: 500_000 } },
      },
      [`${base}/api/usage/token/`]: {
        json: {
          data: {
            object: 'token_usage',
            total_granted: 1_000_000,
            total_used: 0,
            total_available: 1_000_000,
            unlimited_quota: false,
          },
        },
      },
    });
    await s.add('r', 'relay');
    await s.store.save('r', {
      type: 'apiKey',
      key: 'sk-relay',
      baseUrl: base,
      adapter: 'new-api',
    });

    expect((await refreshAccount(s.deps, 'r')).type).toBe('ok');
    expect(await getRelayMeta(s.repos, 'r')).toEqual({
      type: 'new-api',
      version: 'v1.2.3',
      latencyMs: expect.any(Number),
      checkedAt: NOW.getTime(),
    });
  });
});

describe.each([
  ['codex', 'https://auth.openai.com/oauth/token'],
  ['antigravity', 'https://oauth2.googleapis.com/token'],
])('%s expiring OAuth refresh', (providerId, tokenUrl) => {
  const environmentKeys = [
    'EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID',
    'EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET',
  ] as const;
  let previousEnvironment: (string | undefined)[];
  beforeAll(() => {
    previousEnvironment = environmentKeys.map((key) => process.env[key]);
    for (const key of environmentKeys) process.env[key] = 'test-client-config';
  });
  afterAll(() => {
    environmentKeys.forEach((key, index) => {
      const value = previousEnvironment[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  });

  async function expiringAccount(reply: Parameters<typeof fakeFetch>[0][string]) {
    const s = await setup({ [tokenUrl]: reply });
    await s.add('oauth', providerId, 'unused', { authMethod: 'oauthPkce' });
    const credential = {
      type: 'oauth' as const,
      accessToken: 'private-old-access',
      refreshToken: 'private-refresh-token',
      expiresAt: NOW.getTime() + 30_000,
    };
    await s.store.save('oauth', credential);
    const snapshot: UsageSnapshot = {
      providerId,
      accountId: 'oauth',
      fetchedAt: NOW.toISOString(),
      meters: [
        {
          id: 'weekly',
          label: 'Weekly',
          scope: { type: 'overall' },
          kind: { type: 'percent', used: 90 },
        },
      ],
      status: { type: 'ok' },
    };
    await s.repos.snapshots.save(snapshot);
    return { ...s, credential, snapshot };
  }

  it.each([
    ['400 invalid request', { status: 400, json: { error: 'invalid_request' } }, 'server'],
    ['401 invalid client', { status: 401, json: { error: 'invalid_client' } }, 'server'],
    ['403 proxy rejection', { status: 403, text: 'private-proxy-body' }, 'server'],
    ['503', { status: 503, text: 'private-server-body' }, 'server'],
    ['429', { status: 429, headers: { 'retry-after': '120' } }, 'rate-limited'],
    [
      '429 HTTP date',
      { status: 429, headers: { 'retry-after': new Date(NOW.getTime() + 120_000).toUTCString() } },
      'rate-limited',
    ],
    ['malformed JSON', { text: '{private-server-body' }, 'server'],
    ['missing token', { json: { expires_in: 60 } }, 'server'],
    ['invalid token structure', { json: { access_token: 42, expires_in: 60 } }, 'server'],
  ] satisfies [string, Parameters<typeof fakeFetch>[0][string], string][])(
    'records %s without abandoning the cycle or replacing credentials/snapshots',
    async (_, reply, kind) => {
      const s = await expiringAccount(reply);
      resetCoordinatorForTests();
      const publish = jest.fn().mockResolvedValue(undefined);
      const result = await runRefreshCycle(
        {
          ...s.deps,
          publish,
          notifier: {
            permission: async () => 'granted',
            send: async () => {},
            scheduled: async () => [],
            cancel: async () => {},
          },
        },
        { force: true },
      );
      expect(result.outcomes.oauth).toMatchObject({ type: 'failed', kind });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(result.alertsSent).toBe(1);
      expect(await s.store.load('oauth')).toEqual(s.credential);
      expect(await s.repos.snapshots.latest('oauth', providerId)).toEqual(s.snapshot);
      expect(await s.repos.health.get('oauth')).toMatchObject({
        failures: 1,
        statusType: kind === 'rate-limited' ? 'stale' : 'error',
      });
      expect(s.f.calls.map((call) => call.url)).toEqual([tokenUrl]);
      expect(JSON.stringify(result)).not.toContain('private-');
      if (kind === 'rate-limited') {
        expect(await s.repos.health.get('oauth')).toMatchObject({
          retryAfterAt: NOW.getTime() + 120_000,
        });
        expect(await refreshAccount(s.deps, 'oauth', { force: true })).toEqual({
          type: 'skipped',
          reason: 'rate-limited',
          retryAfterAt: NOW.getTime() + 120_000,
        });
        expect(s.f.calls).toHaveLength(1);
        s.clock.t += 120_001;
        expect(await refreshAccount(s.deps, 'oauth', { force: true })).toMatchObject({
          type: 'failed',
          kind: 'rate-limited',
        });
        expect(s.f.calls).toHaveLength(2);
      }
    },
  );

  it('persists successful token rotation before fetching fresh usage', async () => {
    const s = await expiringAccount({});
    const f = fakeFetch({
      [tokenUrl]: { json: { access_token: 'new', refresh_token: 'rotated', expires_in: 3600 } },
      'https://chatgpt.com/backend-api/wham/usage': {
        json: { rate_limit: { primary_window: { used_percent: 25 } } },
      },
      'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist': {
        json: { cloudaicompanionProject: 'project' },
      },
      'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary': {
        json: {
          groups: [
            { displayName: 'Models', buckets: [{ bucketId: 'weekly', remainingFraction: 0.75 }] },
          ],
        },
      },
    });
    s.deps.fetch = f.fetch;
    expect(await refreshAccount(s.deps, 'oauth', { force: true })).toMatchObject({
      type: 'ok',
      snapshot: { meters: [{ kind: { type: 'percent', used: 25 } }] },
    });
    expect(await s.store.load('oauth')).toMatchObject({
      accessToken: 'new',
      refreshToken: 'rotated',
      expiresAt: NOW.getTime() + 3_600_000,
    });
    expect(await s.repos.health.get('oauth')).toMatchObject({ failures: 0, statusType: 'ok' });
    expect(f.calls[0].url).toBe(tokenUrl);
    expect(f.calls.slice(1).every((call) => call.headers.Authorization === 'Bearer new')).toBe(
      true,
    );
  });

  it.each([400, 401, 403])(
    'marks an explicit invalid_grant as expired credentials (HTTP %s)',
    async (status) => {
      const s = await expiringAccount({ status, json: { error: 'invalid_grant' } });
      expect(await refreshAccount(s.deps, 'oauth', { force: true })).toMatchObject({
        type: 'failed',
        kind: 'invalid-credential',
      });
      expect(await s.repos.health.get('oauth')).toMatchObject({
        failures: 0,
        statusType: 'authExpired',
      });
      expect(await s.store.load('oauth')).toEqual(s.credential);
      expect(await s.repos.snapshots.latest('oauth', providerId)).toEqual(s.snapshot);
    },
  );

  it('still rejects unknown refresh failures without mutating stored credentials', async () => {
    const s = await expiringAccount({});
    const failure = new Error('unknown refresh failure');
    s.deps.fetch = jest.fn().mockRejectedValue(failure);
    await expect(refreshAccount(s.deps, 'oauth', { force: true })).rejects.toBe(failure);
    expect(await s.store.load('oauth')).toEqual(s.credential);
    expect(await s.repos.snapshots.latest('oauth', providerId)).toEqual(s.snapshot);
    expect(await s.repos.health.get('oauth')).toBeNull();
  });

  it('still rejects credential persistence failures after successful token rotation', async () => {
    const s = await expiringAccount({
      json: { access_token: 'new', refresh_token: 'rotated', expires_in: 3600 },
    });
    const failure = new Error('secure storage write failed');
    jest.spyOn(s.store, 'save').mockRejectedValueOnce(failure);
    await expect(refreshAccount(s.deps, 'oauth', { force: true })).rejects.toBe(failure);
    expect(await s.store.load('oauth')).toEqual(s.credential);
    expect(await s.repos.snapshots.latest('oauth', providerId)).toEqual(s.snapshot);
    expect(await s.repos.health.get('oauth')).toBeNull();
  });
});

describe('refreshAll / loadSnapshot', () => {
  it('refreshes every account independently', async () => {
    const s = await setup({
      [POE]: { status: 500 },
      [OR_KEY]: { json: { data: { usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 1 } } },
    });
    await s.add('p', 'poe');
    await s.add('o', 'openrouter');
    const out = await refreshAll(s.deps);
    expect(out.p.type).toBe('failed');
    expect(out.o.type).toBe('ok');
  });

  it('settles the whole bounded queue before propagating the first unknown account failure', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    for (let i = 0; i < 9; i++) await s.add(`a${i}`, 'poe');
    const failure = new Error('account read failed');
    const get = s.repos.accounts.get.bind(s.repos.accounts);
    const visited: string[] = [];
    jest.spyOn(s.repos.accounts, 'get').mockImplementation(async (id) => {
      visited.push(id);
      if (id === 'a0') throw failure;
      return get(id);
    });
    // Avoid unrelated overlapping transactions in the simple SQLite test driver.
    jest.spyOn(s.repos.snapshots, 'save').mockResolvedValue(undefined);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetchUsage = s.deps.fetch;
    s.deps.fetch = (async (...args: Parameters<typeof fetch>) => {
      await gate;
      return fetchUsage(...args);
    }) as typeof fetch;
    let settled = false;
    const result = refreshAll(s.deps, { force: true });
    const observed = result.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rejectedEarly = settled;
    release();
    await expect(result).rejects.toBe(failure);
    await observed;
    expect(rejectedEarly).toBe(false);
    expect(new Set(visited).size).toBe(9);
    expect(s.f.calls.filter((call) => call.url === POE)).toHaveLength(8);
  });

  it('retains the first observed rejection even when it is undefined', async () => {
    const s = await setup({});
    await s.add('a', 'poe');
    await s.add('b', 'poe');
    const get = jest
      .spyOn(s.repos.accounts, 'get')
      .mockRejectedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('later failure'));
    await expect(refreshAll(s.deps)).rejects.toBeUndefined();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('bounds concurrent account fetches to four and preserves all outcomes', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    for (let i = 0; i < 11; i++) await s.add(`a${i}`, 'poe');
    jest.spyOn(s.repos.snapshots, 'save').mockResolvedValue(undefined);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let active = 0;
    let peak = 0;
    const fetchUsage = s.deps.fetch;
    s.deps.fetch = (async (...args: Parameters<typeof fetch>) => {
      active++;
      peak = Math.max(peak, active);
      await gate;
      try {
        return await fetchUsage(...args);
      } finally {
        active--;
      }
    }) as typeof fetch;
    const work = refreshAll(s.deps);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const firstWave = active;
    release();
    const outcomes = await work;
    expect(firstWave).toBe(4);
    expect(peak).toBe(4);
    expect(Object.keys(outcomes)).toHaveLength(11);
    expect(Object.values(outcomes).every((o) => o.type === 'ok')).toBe(true);
  });

  it('serializes overlapping single and all-account refreshes and rechecks Retry-After', async () => {
    const s = await setup({ [POE]: { status: 429, headers: { 'retry-after': '600' } } });
    await s.add('a', 'poe');
    const [single, all] = await Promise.all([
      refreshAccount(s.deps, 'a', { force: true }),
      refreshAll(s.deps, { force: true }),
    ]);
    expect(single).toMatchObject({ type: 'failed', kind: 'rate-limited' });
    expect(all.a).toEqual({
      type: 'skipped',
      reason: 'rate-limited',
      retryAfterAt: NOW.getTime() + 600_000,
    });
    expect(s.f.calls).toHaveLength(1);
  });

  it('propagates account-list and paused-settings failures before starting requests', async () => {
    const s = await setup({});
    const failure = new Error('storage unavailable');
    jest.spyOn(s.repos.accounts, 'list').mockRejectedValueOnce(failure);
    await expect(refreshAll(s.deps)).rejects.toBe(failure);
    jest.spyOn(s.repos.settings, 'getJson').mockRejectedValueOnce(failure);
    await expect(refreshAll(s.deps)).rejects.toBe(failure);
    expect(s.f.calls).toHaveLength(0);
  });

  it('skips paused accounts in refreshAll, while a forced single refresh still works', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    await s.add('a', 'poe');
    await s.add('b', 'poe');
    await setAccountPaused(s.repos, 'a', true);
    const out = await refreshAll(s.deps, { force: true });
    expect(out.a).toEqual({ type: 'skipped', reason: 'paused' });
    expect(out.b.type).toBe('ok');
    expect(await s.repos.snapshots.latest('a', 'poe')).toBeNull();
    expect(await s.repos.snapshots.latest('b', 'poe')).not.toBeNull();
    const calls = s.f.calls.length;
    expect((await refreshAccount(s.deps, 'a', { force: true })).type).toBe('ok');
    expect(s.f.calls.length).toBeGreaterThan(calls);
    expect(await s.repos.snapshots.latest('a', 'poe')).not.toBeNull();
  });

  it('reconstructs read-only manual history and reads stored snapshots for automatic accounts', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 5 } } });
    await s.add('a', 'poe');
    expect(await loadSnapshot(s.repos, 'a', NOW)).toBeNull();
    await refreshAccount(s.deps, 'a');
    expect((await loadSnapshot(s.repos, 'a', NOW))?.status).toEqual({ type: 'ok' });
    await s.repos.accounts.create({
      id: 'm',
      providerId: 'claude',
      label: 'm',
      authMethod: 'manual',
      createdAt: 2,
      manual: {
        planName: 'Pro',
        meters: [
          {
            id: 'weekly',
            label: 'Weekly',
            window: { type: 'weekly' },
            anchor: '2026-10-01T00:00:00Z',
            unit: '%',
            percent: true,
          },
        ],
      },
    });
    const snap = await loadSnapshot(s.repos, 'm', NOW);
    expect(snap?.status).toEqual({ type: 'manual' });
    expect(snap?.meters[0].resetsAt).toBe('2026-10-08T00:00:00.000Z');
    expect(await loadSnapshot(s.repos, 'ghost', NOW)).toBeNull();
  });
});
