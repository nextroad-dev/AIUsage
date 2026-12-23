import { beginCallbackWait, isAwaitingCallback } from '@/authkit/callback-session';
import {
  DeviceFlowError,
  pollDeviceFlow,
  realDeps,
  startDeviceFlow,
  type FlowDeps,
} from '@/authkit/device-flow';
import { jwtClaims } from '@/authkit/jwt';
import { redirectOAuthSystemPath } from '@/authkit/oauth-callback-route';
import { ChunkedStore, memoryKv } from '@/authkit/secure';
import { CredentialManager } from '@/authkit/refresh';
import { AuthExpiredError } from '@/core/errors';
import { tryCapture } from '@/authkit/web-session';
import {
  isAllowedNavigation,
  isCaptureComplete,
  looksLoggedOut,
  toSessionCredential,
} from '@/authkit/webview-capture';

const cfg = {
  clientId: 'client',
  deviceCodeUrl: 'https://auth.test/device',
  tokenUrl: 'https://auth.test/token',
};
const depsFor = (body: unknown, status = 200): FlowDeps => ({
  fetch: jest.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })),
  now: () => 1000,
  sleep: async () => {},
});
const deviceReply = {
  device_code: 'd',
  user_code: 'u',
  verification_url: 'https://auth.test/verify',
};

describe('device authorization boundary responses', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([{}, { interval: -1 }, { interval: 0 }, { interval: '5' }])(
    'uses documented defaults for omitted or invalid optional timing: %p',
    async (extra) => {
      const result = await startDeviceFlow(cfg, depsFor({ ...deviceReply, ...extra }));
      expect(result).toEqual({
        deviceCode: 'd',
        userCode: 'u',
        verificationUri: 'https://auth.test/verify',
        verificationUriComplete: undefined,
        interval: 5,
        expiresAt: 901000,
      });
    },
  );

  it('keeps a complete verification link and rejects missing required fields independently', async () => {
    expect(
      await startDeviceFlow(
        cfg,
        depsFor({
          ...deviceReply,
          verification_uri_complete: 'https://auth.test/verify?u=u',
        }),
      ),
    ).toMatchObject({
      verificationUriComplete: 'https://auth.test/verify?u=u',
    });
    for (const body of [
      { ...deviceReply, user_code: 3 },
      { ...deviceReply, verification_url: null },
    ]) {
      await expect(startDeviceFlow(cfg, depsFor(body))).rejects.toMatchObject({
        code: 'failed',
      });
    }
    await expect(startDeviceFlow(cfg, depsFor(deviceReply, 503))).rejects.toMatchObject({
      code: 'failed',
    });
    const broken = depsFor({});
    broken.fetch = jest.fn().mockResolvedValue({
      status: 502,
      json: async () => {
        throw new Error('html error');
      },
    });
    await expect(startDeviceFlow(cfg, broken)).rejects.toMatchObject({
      code: 'failed',
    });
  });

  it('expires before the initial poll and rejects an unstructured token response', async () => {
    const start = {
      deviceCode: 'd',
      userCode: 'u',
      verificationUri: 'v',
      interval: 5,
      expiresAt: 1000,
    };
    await expect(pollDeviceFlow(cfg, start, { deps: depsFor({}) })).rejects.toMatchObject({
      code: 'expired',
    });
    await expect(
      pollDeviceFlow(cfg, { ...start, expiresAt: 99999 }, { deps: depsFor({ error: 42 }) }),
    ).rejects.toMatchObject({ code: 'failed', message: 'unexpected response' });
  });

  it('uses real network and clock adapters and supports normal and cancelled delays', async () => {
    jest.useFakeTimers();
    const network = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(deviceReply)));
    const now = Date.now();
    expect(realDeps.now()).toBe(now);
    await expect(startDeviceFlow(cfg)).resolves.toMatchObject({
      deviceCode: 'd',
      expiresAt: now + 900000,
    });
    expect(network).toHaveBeenCalledWith(
      cfg.deviceCodeUrl,
      expect.objectContaining({ method: 'POST' }),
    );
    const delay = realDeps.sleep(10);
    await jest.advanceTimersByTimeAsync(10);
    await expect(delay).resolves.toBeUndefined();
    const abort = new AbortController();
    const cancelled = realDeps.sleep(1000, abort.signal);
    const rejected = expect(cancelled).rejects.toMatchObject({
      code: 'cancelled',
    });
    abort.abort();
    await rejected;
    expect(new DeviceFlowError('failed').message).toBe('failed');
    await expect(
      pollDeviceFlow(cfg, {
        deviceCode: 'd',
        userCode: 'u',
        verificationUri: 'v',
        interval: 1,
        expiresAt: now - 1,
      }),
    ).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('capture and callback boundary values', () => {
  it.each([
    { type: 'apiKey', key: 'new-key' },
    { type: 'session', cookies: {} },
  ])('reuses a replacement credential saved by another caller: %p', async (replacement) => {
    const store = {
      load: jest
        .fn()
        .mockResolvedValueOnce({ type: 'oauth', accessToken: 'old' })
        .mockResolvedValueOnce(replacement),
    };
    const manager = new CredentialManager(store as never, 0);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new AuthExpiredError())
      .mockResolvedValueOnce('retried');
    await expect(
      manager.withAuth(
        'a',
        { refresh: jest.fn() } as never,
        { now: () => new Date() } as never,
        fn,
      ),
    ).resolves.toBe('retried');
    expect(fn).toHaveBeenLastCalledWith(replacement);
  });
  it('ends callback ownership idempotently and survives an invalid router input', () => {
    const end = beginCallbackWait();
    expect(isAwaitingCallback()).toBe(true);
    end();
    end();
    expect(isAwaitingCallback()).toBe(false);
    const invalid = {
      trim: () => {
        throw new Error('bad router path');
      },
    };
    expect(
      redirectOAuthSystemPath({
        path: invalid as unknown as string,
        initial: false,
      }),
    ).toBe(invalid);
  });

  it('does not return scalar JWT payloads as claims', () => {
    for (const value of [null, 1, 'token', false]) {
      expect(
        jwtClaims('h.' + Buffer.from(JSON.stringify(value)).toString('base64url') + '.s'),
      ).toBeUndefined();
    }
  });

  it('captures cookie-only sessions using default storage and rejects missing required storage', async () => {
    const spec = {
      loginUrl: 'https://a.test',
      cookieDomains: ['a.test'],
      anyOfCookies: ['sid'],
    };
    await expect(tryCapture(spec, { get: async () => ({ sid: 'secret' }) })).resolves.toEqual({
      type: 'session',
      cookies: { sid: 'secret' },
      storage: {},
    });
    expect(
      isCaptureComplete(
        { ...spec, allOfStorageKeys: ['token'] },
        { cookies: { sid: 's' }, storage: {} },
      ),
    ).toBe(false);
    expect(
      toSessionCredential({ ...spec, anyOfCookies: [] }, { cookies: { other: 'o' }, storage: {} }),
    ).toEqual({ type: 'session', cookies: { other: 'o' }, storage: {} });
    expect(isAllowedNavigation(spec, 'not a url')).toBe(false);
    expect(isAllowedNavigation(spec, 'https://a.test')).toBe(true);
    expect(looksLoggedOut(spec, 'https://a.test/login')).toBe(false);
  });

  it.each(['{}', '{"n":"2"}', '{"n":-1}', '{invalid'])(
    'treats corrupt chunk metadata as missing: %s',
    async (meta) => {
      const kv = memoryKv();
      await kv.set('value.meta', meta);
      await expect(new ChunkedStore(kv).get('value')).resolves.toBeNull();
    },
  );
});
