import { DeviceFlowError, type FlowDeps } from '@/authkit/device-flow';
import {
  claimTimeMs,
  completeCodexDevice,
  credentialFromTokens,
  refreshCodexCredential,
  startCodexDevice,
} from '@/providers/codex/auth';
import { beginDeviceSignIn } from '@/providers/device-signin';

const now = 1000;
const deps = (body: unknown, status = 200): FlowDeps => ({
  fetch: jest.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })),
  now: () => now,
  sleep: async () => {},
});

describe('Codex token boundary responses', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('ignores invalid subscription dates and accepts epoch seconds or milliseconds', () => {
    expect(claimTimeMs(1000)).toBe(1000000);
    expect(claimTimeMs(1700000000000)).toBe(1700000000000);
    for (const value of [NaN, -1, 0, Infinity, 'invalid', null])
      expect(claimTimeMs(value)).toBeUndefined();
    expect(credentialFromTokens({ access_token: 'opaque' }, now)).toMatchObject({
      expiresAt: undefined,
    });
    expect(credentialFromTokens({ access_token: 'opaque', expires_in: 1 }, now)).toMatchObject({
      expiresAt: 2000,
    });
  });

  it('uses production request adapters for device startup and expired completion without networking', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ device_auth_id: 'd', usercode: 'u' })));
    expect(await startCodexDevice()).toMatchObject({
      deviceAuthId: 'd',
      userCode: 'u',
      intervalSec: 5,
    });
    await expect(
      completeCodexDevice({
        deviceAuthId: 'd',
        userCode: 'u',
        verificationUri: 'v',
        intervalSec: 1,
        expiresAt: 0,
      }),
    ).rejects.toBeInstanceOf(DeviceFlowError);
  });

  it('reports a malformed or non-JSON startup response as a failed flow', async () => {
    await expect(startCodexDevice(deps({ usercode: 'u' }))).rejects.toMatchObject({
      code: 'failed',
      message: 'Could not start sign-in (HTTP 200).',
    });
    const nonJson = deps({});
    nonJson.fetch = jest.fn().mockResolvedValue(new Response('not-json', { status: 503 }));
    await expect(startCodexDevice(nonJson)).rejects.toMatchObject({
      code: 'failed',
      message: 'Could not start sign-in (HTTP 503).',
    });
  });

  it('rethrows unexpected JSON parser errors rather than misclassifying them as invalid upstream data', async () => {
    const failure = new Error('parser unavailable');
    const parse = JSON.parse;
    jest.spyOn(JSON, 'parse').mockImplementation((value, reviver) => {
      if (value === 'parser-failure') throw failure;
      return parse(value, reviver);
    });
    const network = jest.fn().mockResolvedValue(new Response('parser-failure'));
    await expect(
      refreshCodexCredential(
        { type: 'oauth', accessToken: 'a', refreshToken: 'r' },
        { fetch: network, now: () => now },
      ),
    ).rejects.toBe(failure);
  });

  it('completes the exported device sign-in wrapper using default dependencies', async () => {
    jest.useFakeTimers();
    const startTime = Date.now();
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ device_auth_id: 'd', usercode: 'u', interval: 1 })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_code: 'code',
            code_verifier: 'verifier',
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 })),
      );
    const flow = await beginDeviceSignIn('codexDevice');
    expect(flow.userCode).toBe('u');
    const pending = flow.wait();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await pending).toMatchObject({
      type: 'oauth',
      accessToken: 'token',
      expiresAt: startTime + 3601000,
    });
  });
});
