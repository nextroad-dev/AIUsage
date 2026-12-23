import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { Linking, Platform } from 'react-native';

import { browserAuthorizeDeps, startBrowserAuthorization } from '@/authkit/browser-authorize';
import { startAntigravitySignIn } from '@/providers/antigravity/auth';
import { startCodexBrowserSignIn } from '@/providers/codex/browser';
import { startOpenRouterSignIn } from '@/providers/openrouter/auth';

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: jest.fn(async (length) => new Uint8Array(length).fill(1)),
  digestStringAsync: jest.fn(async () => 'digest=='),
}));
jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(),
  dismissAuthSession: jest.fn(),
}));
jest.mock('../../../modules/usage-oauth-loopback', () => ({
  loopbackNativeModule: () => ({
    start: async (_provider: string, port: number) => ({ port }),
    stop: async () => {},
  }),
}));

const open = jest.mocked(WebBrowser.openAuthSessionAsync);
const savedPlatform = Platform.OS;
const envId = process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID;
const envSecret = process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET;

afterEach(() => {
  Object.defineProperty(Platform, 'OS', {
    value: savedPlatform,
    configurable: true,
  });
  process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID = envId;
  process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET = envSecret;
  jest.restoreAllMocks();
});

describe('default browser adapters', () => {
  it('delegates to Expo on iOS and Android and always removes the Android link listener', async () => {
    open.mockResolvedValue({
      type: 'success',
      url: 'usage://oauth/codex?code=c',
    } as never);
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    await expect(
      browserAuthorizeDeps.openAuthSession('https://auth.test', 'usage://oauth/codex'),
    ).resolves.toMatchObject({ type: 'success' });
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    const remove = jest.fn();
    jest
      .spyOn(Linking, 'addEventListener')
      .mockReturnValue({ remove } as unknown as ReturnType<typeof Linking.addEventListener>);
    await expect(
      browserAuthorizeDeps.openAuthSession('https://auth.test', 'usage://oauth/codex'),
    ).resolves.toMatchObject({ type: 'success' });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('delegates digests and network calls and tolerates dismissal after the session is gone', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await expect(browserAuthorizeDeps.fetch('https://auth.test')).resolves.toBeInstanceOf(Response);
    expect(fetch).toHaveBeenCalledWith('https://auth.test');
    await expect(browserAuthorizeDeps.digestBase64('verifier')).resolves.toBe('digest==');
    expect(Crypto.digestStringAsync).toHaveBeenCalledWith('SHA-256', 'verifier', {
      encoding: 'base64',
    });
    jest.mocked(WebBrowser.dismissAuthSession).mockImplementationOnce(() => {
      throw new Error('already closed');
    });
    expect(() => browserAuthorizeDeps.dismissAuthSession()).not.toThrow();
    browserAuthorizeDeps.dismissAuthSession();
    expect(WebBrowser.dismissAuthSession).toHaveBeenCalledTimes(2);
  });

  it('starts each provider through default adapters and cancels an unopened session idempotently', async () => {
    process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_ID = 'client';
    process.env.EXPO_PUBLIC_ANTIGRAVITY_CLIENT_SECRET = 'secret';
    for (const begin of [startOpenRouterSignIn, startCodexBrowserSignIn, startAntigravitySignIn]) {
      const session = await begin();
      expect(session.authorizationUrl).toMatch(/^https:/);
      session.cancel();
      session.cancel();
      await expect(session.authorize()).rejects.toMatchObject({
        code: 'cancelled',
      });
    }
    const session = await startBrowserAuthorization({
      provider: 'codex',
      ports: [1455],
      timeoutMs: 1000,
      buildAuthorizationUrl: () => 'https://auth.test',
      exchange: jest.fn(),
    });
    session.cancel();
    expect(session.redirectUri).toBe('http://127.0.0.1:1455/auth/callback');
  });
});
