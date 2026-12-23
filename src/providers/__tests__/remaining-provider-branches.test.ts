import { AuthExpiredError } from '@/core/errors';
import type { Credential } from '@/core/types';
import { antigravityPlugin, parseBuckets, parseSummary } from '@/providers/antigravity';
import {
  antigravityClient,
  refreshAntigravity,
  startAntigravitySignIn,
} from '@/providers/antigravity/auth';
import { beginDeviceSignIn } from '@/providers/device-signin';
import { relayPlugin, relaySnapshot } from '@/providers/relay';
import { getRelayMetas } from '@/providers/relay/meta';
import { ADAPTERS, adapterFor, createContext, refreshBilling } from '@/providers/relay/inspect';
import { supportsCredential } from '@/providers/registry';
import { NOW } from '@/test-utils/fetch';

const client = { clientId: 'client', clientSecret: 'secret' };
const savedId = process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID;
const savedSecret = process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET;

afterEach(() => {
  process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID = savedId;
  process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET = savedSecret;
  jest.restoreAllMocks();
});

describe('remaining provider failure and metadata paths', () => {
  it('requires both desktop OAuth client fields independently', () => {
    delete process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID;
    delete process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET;
    expect(() => antigravityClient()).toThrow('configuration-missing');
    process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID = 'id';
    expect(() => antigravityClient()).toThrow('configuration-missing');
  });

  it.each([400, 503])(
    'classifies failed Antigravity code exchanges by response status %s',
    async (status) => {
      const session = await startAntigravitySignIn(
        {
          now: () => 1000,
          randomBytes: async (length) => new Uint8Array(length),
          digestBase64: async () => 'challenge',
          startLoopback: async (_provider, port) => ({ port }),
          stopLoopback: async () => {},
          dismissAuthSession: () => {},
          openAuthSession: async (url) => ({
            type: 'success',
            url:
              'usage://oauth/antigravity?code=code&state=' + new URL(url).searchParams.get('state'),
          }),
          fetch: jest.fn().mockResolvedValue(new Response('{}', { status })),
        },
        client,
      );
      await expect(session.authorize()).rejects.toMatchObject({
        code: status < 500 ? 'rejected' : 'failed',
      });
    },
  );

  it('rejects non-OAuth and missing-refresh credentials before network access', async () => {
    for (const cred of [
      { type: 'apiKey', key: 'key' },
      { type: 'oauth', accessToken: 'token' },
    ] as Credential[])
      await expect(
        refreshAntigravity(cred, { fetch: jest.fn(), now: () => NOW }, client),
      ).rejects.toBeInstanceOf(AuthExpiredError);
    await expect(
      antigravityPlugin().fetchUsage(
        'a',
        { type: 'apiKey', key: 'key' },
        { fetch: jest.fn(), now: () => NOW },
      ),
    ).rejects.toBeInstanceOf(AuthExpiredError);
    expect(parseSummary({ groups: [{}] })).toEqual([]);
    expect(parseBuckets({ buckets: [{}] })).toEqual([]);
  });

  it('uses measured model quotas when the optional summary is absent', async () => {
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ cloudaicompanionProject: 'project' })))
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: {
              model: {
                displayName: 'Model',
                quotaInfo: { remainingFraction: 0.5 },
              },
            },
          }),
        ),
      );
    const result = await antigravityPlugin().fetchUsage(
      'a',
      { type: 'oauth', accessToken: 'token' },
      { fetch, now: () => NOW },
    );
    expect(result.meters[0].kind).toEqual({ type: 'percent', used: 50 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('uses the default GitHub client id when no per-call client override is supplied', async () => {
    const fetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          device_code: 'd',
          user_code: 'u',
          verification_uri: 'https://auth.test',
        }),
      ),
    );
    const flow = await beginDeviceSignIn('githubDevice', {
      fetch,
      now: () => 1000,
      sleep: async () => {},
    });
    expect(flow.userCode).toBe('u');
    expect(String(fetch.mock.calls[0][1].body)).toContain('client_id=');
    expect(
      supportsCredential('codex', 'manual', {
        type: 'oauth',
        accessToken: 't',
      }),
    ).toBe(false);
    expect(
      supportsCredential('codex', 'webviewSession', {
        type: 'oauth',
        accessToken: 't',
      }),
    ).toBe(false);
  });

  it('publishes relay diagnostics and keeps unsupported billing explicitly unsupported', async () => {
    const fetch = jest.fn(
      async (url) =>
        new Response(
          JSON.stringify(String(url).endsWith('/key/info') ? { info: { spend: 1 } } : {}),
        ),
    );
    const onRelayMeta = jest.fn();
    const result = await relayPlugin().fetchUsage(
      'a',
      {
        type: 'apiKey',
        key: 'key',
        baseUrl: 'https://relay.test',
        adapter: 'litellm',
      },
      { fetch, now: () => NOW, onRelayMeta },
    );
    expect(result.status.type).toBe('ok');
    expect(onRelayMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'litellm',
        latencyMs: expect.any(Number),
      }),
    );
    expect(relaySnapshot('a', { supported: false }, 'unknown', NOW).status.type).toBe(
      'unsupported',
    );
    expect(
      await getRelayMetas({
        settings: { getJson: async () => ({ absent: null, array: [] }) },
      } as never),
    ).toEqual({});
    const newApi = jest.fn(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/api/status')
              ? { version: 'v2' }
              : { object: 'token_usage', total_used: 1 },
          ),
        ),
    );
    await relayPlugin().fetchUsage(
      'a',
      {
        type: 'apiKey',
        key: 'key',
        baseUrl: 'https://relay.test',
        adapter: 'new-api',
      },
      { fetch: newApi, now: () => NOW, onRelayMeta },
    );
    expect(onRelayMeta).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'v2' }));
    const inspected = await refreshBilling({
      baseUrl: 'https://relay.test',
      apiKey: 'key',
      fetch: newApi,
    });
    expect(inspected.adapter).toBe('new-api');
  });

  it('reads successful One API account-wide billing with a user id', async () => {
    const ctx = createContext(
      'https://relay.test',
      'key',
      jest.fn(
        async (url) =>
          new Response(
            JSON.stringify(String(url).endsWith('/api/user/self') ? { quota: 500000 } : {}),
          ),
      ),
      1000,
      '1',
    );
    expect(await adapterFor('one-api')!.billing(ctx)).toEqual({
      supported: true,
      currency: 'USD',
      remaining: 1,
    });
  });

  it('reads a cached settings version after skipping an absent status probe', async () => {
    const original = ADAPTERS.find((adapter) => adapter.type === 'litellm')!;
    const billing = jest.spyOn(original, 'billing').mockImplementation(async (ctx) => {
      ctx.cache.set(
        'p:/api/v1/settings/public',
        Promise.resolve({ status: 200, json: { version: 'v2' } }),
      );
      return { supported: true, used: 1 };
    });
    const result = await refreshBilling({
      baseUrl: 'https://relay.test',
      apiKey: 'key',
      adapter: 'litellm',
      fetch: jest.fn(),
    });
    expect(result.version).toBe('v2');
    expect(billing).toHaveBeenCalledTimes(1);
    billing.mockRestore();
    const noVersion = await refreshBilling({
      baseUrl: 'https://relay.test',
      apiKey: 'key',
      adapter: 'new-api',
      fetch: jest.fn(
        async (url) =>
          new Response(
            JSON.stringify(
              String(url).endsWith('/api/usage/token/')
                ? { object: 'token_usage', total_used: 1 }
                : {},
            ),
          ),
      ),
    });
    expect(noVersion.version).toBeUndefined();
  });
});
