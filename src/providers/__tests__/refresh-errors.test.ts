import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { AuthExpiredError, HttpError } from '@/core/errors';
import type { Credential, FetchContext, ProviderPlugin } from '@/core/types';
import { refreshAntigravity } from '@/providers/antigravity/auth';
import { refreshCodexCredential } from '@/providers/codex/auth';
import { ctxWith, NOW } from '@/test-utils/fetch';

const client = { clientId: 'test-client', clientSecret: 'test-client-secret' };
const credential: Credential = {
  type: 'oauth',
  accessToken: 'stored-access',
  refreshToken: 'stored-refresh',
  expiresAt: NOW.getTime() - 1,
};
const providers = [
  [
    'Codex',
    (cred: Credential, ctx: FetchContext) =>
      refreshCodexCredential(cred, { fetch: ctx.fetch, now: () => ctx.now().getTime() }),
  ],
  ['Antigravity', (cred: Credential, ctx: FetchContext) => refreshAntigravity(cred, ctx, client)],
] as const;

describe.each(providers)('%s refresh error classification', (_name, refresh) => {
  afterEach(() => jest.restoreAllMocks());

  it.each([400, 401, 403])(
    'requires sign-in for an explicit invalid_grant (HTTP %s)',
    async (status) => {
      const fetch = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'private rejection detail',
          }),
          { status },
        ),
      );
      const error = await refresh(credential, ctxWith(fetch)).catch((error) => error);
      expect(error).toBeInstanceOf(AuthExpiredError);
      expect(error.message).not.toContain('private');
    },
  );

  it.each([
    [400, '{"error":"invalid_client"}'],
    [400, '{"error":"invalid_request"}'],
    [400, '{"error":"refresh_token_reused"}'],
    [401, '{"error":"unauthorized_client"}'],
    [403, '<html>private proxy rejection</html>'],
    [400, ''],
    [400, 'null'],
    [400, '{"error":{"code":"invalid_grant"}}'],
    [400, '{"error_description":"invalid_grant"}'],
    [502, 'private upstream error'],
    [503, '{"error":"temporarily_unavailable"}'],
  ])(
    'keeps an unexplained HTTP %s retryable and preserves the stored grant (%s)',
    async (status, body) => {
      const fetch = jest
        .fn()
        .mockResolvedValueOnce(new Response(body, { status }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: 'new', expires_in: 3600 })),
        );
      const store = new CredentialStore(memoryKv());
      await store.save('a', credential);
      const manager = new CredentialManager(store);
      const plugin: ProviderPlugin = { id: 'test', fetchUsage: jest.fn(), refresh };
      const ctx = ctxWith(fetch);
      const error = await manager.getFresh('a', plugin, ctx).catch((error) => error);
      expect(error).toBeInstanceOf(HttpError);
      expect(error).not.toBeInstanceOf(AuthExpiredError);
      expect(error).toMatchObject({ status, message: `HTTP ${status}` });
      expect(await store.load('a')).toEqual(credential);
      await expect(manager.getFresh('a', plugin, ctx)).resolves.toMatchObject({
        accessToken: 'new',
        refreshToken: 'stored-refresh',
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it('preserves rate limiting even if the response body says invalid_grant', async () => {
    const fetch = jest.fn().mockResolvedValue(
      new Response('{"error":"invalid_grant"}', {
        status: 429,
        headers: { 'retry-after': '10' },
      }),
    );
    await expect(refresh(credential, ctxWith(fetch))).rejects.toMatchObject({
      name: 'RateLimitedError',
      retryAfterMs: 10_000,
    });
  });

  it.each([new TypeError('reader unavailable'), new SyntaxError('reader unavailable')])(
    'propagates a failed error-body reader without marking the credential expired (%s)',
    async (failure) => {
      const response = new Response('', { status: 403 });
      jest.spyOn(response, 'text').mockRejectedValue(failure);
      const fetch = jest.fn().mockResolvedValue(response);
      await expect(refresh(credential, ctxWith(fetch))).rejects.toBe(failure);
    },
  );

  it('preserves unexpected parser failures from an HTTP error response', async () => {
    const failure = new Error('parser unavailable');
    const parse = JSON.parse;
    jest.spyOn(JSON, 'parse').mockImplementation((value, reviver) => {
      if (value === 'parser-failure') throw failure;
      return parse(value, reviver);
    });
    const fetch = jest.fn().mockResolvedValue(new Response('parser-failure', { status: 400 }));
    await expect(refresh(credential, ctxWith(fetch))).rejects.toBe(failure);
  });
});
