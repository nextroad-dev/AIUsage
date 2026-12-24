import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { TimeoutError } from '@/core/errors';
import type { Credential, ProviderPlugin } from '@/core/types';
import { refreshAntigravity } from '@/providers/antigravity/auth';
import { ctxWith, NOW } from '@/test-utils/fetch';

const client = { clientId: 'test-client', clientSecret: 'test-secret' };
const credential: Credential = {
  type: 'oauth',
  accessToken: 'stored-access',
  refreshToken: 'stored-refresh',
  expiresAt: NOW.getTime() - 1,
};
const tokens = JSON.stringify({
  access_token: 'new-access',
  refresh_token: 'rotated-refresh',
  expires_in: 3600,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const refresh = (fetch: typeof globalThis.fetch) =>
  refreshAntigravity(credential, ctxWith(fetch), client);

function requestHarness() {
  const request = deferred<Response>();
  const fetch = jest.fn((_input: RequestInfo | URL, _init?: RequestInit) => request.promise);
  return { request, fetch };
}

describe('Antigravity error-body refresh deadline', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each(['resolve', 'reject'] as const)(
    'keeps the original ten-second deadline and ignores a late reader %s',
    async (late) => {
      const { request, fetch } = requestHarness();
      const body = deferred<string>();
      const response = new Response('', { status: 403 });
      const read = jest.spyOn(response, 'text').mockReturnValue(body.promise);
      const store = new CredentialStore(memoryKv());
      await store.save('a', credential);
      const save = jest.spyOn(store, 'save');
      const manager = new CredentialManager(store);
      const plugin: ProviderPlugin = {
        id: 'antigravity',
        fetchUsage: jest.fn(),
        refresh: (cred, ctx) => refreshAntigravity(cred, ctx, client),
      };
      let settled = false;
      const work = manager.getFresh('a', plugin, ctxWith(fetch))
        .catch((error: unknown) => error)
        .finally(() => { settled = true; });
      // Headers use six seconds of the same deadline; the error reader ignores abort.
      await jest.advanceTimersByTimeAsync(6_000);
      const signal = fetch.mock.calls[0][1]!.signal!;
      const add = jest.spyOn(signal, 'addEventListener');
      const remove = jest.spyOn(signal, 'removeEventListener');
      request.resolve(response);
      await jest.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledTimes(1);
      const listener = add.mock.calls[0][1];
      expect(add).toHaveBeenCalledWith('abort', listener, { once: true });
      await jest.advanceTimersByTimeAsync(3_999);
      expect(settled).toBe(false);
      expect(signal.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const error = await work;
      expect(error).toBeInstanceOf(TimeoutError);
      expect(signal.aborted).toBe(true);
      expect(remove).toHaveBeenCalledWith('abort', listener);
      expect(jest.getTimerCount()).toBe(0);
      expect(await store.load('a')).toEqual(credential);
      expect(save).not.toHaveBeenCalled();

      if (late === 'resolve') body.resolve('{"error":"invalid_grant"}');
      else body.reject(new TypeError('late reader failure'));
      await jest.advanceTimersByTimeAsync(0);
      expect(await work).toBe(error);
      expect(await store.load('a')).toEqual(credential);
      expect(save).not.toHaveBeenCalled();
      // The timed-out refresh releases its inflight entry, permitting a normal retry.
      fetch.mockResolvedValue(new Response(tokens));
      await expect(manager.getFresh('a', plugin, ctxWith(fetch))).resolves.toMatchObject({
        accessToken: 'new-access', refreshToken: 'rotated-refresh',
      });
      expect(save).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('rejects an error response that arrives after abort without starting its reader', async () => {
    const { request, fetch } = requestHarness();
    const response = new Response('', { status: 403 });
    const read = jest.spyOn(response, 'text').mockReturnValue(new Promise(() => {}));
    const work = refresh(fetch).catch((error: unknown) => error);
    const signal = fetch.mock.calls[0][1]!.signal!;
    const add = jest.spyOn(signal, 'addEventListener');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(signal.aborted).toBe(true);
    request.resolve(response);
    await jest.advanceTimersByTimeAsync(0);
    expect(await work).toBeInstanceOf(TimeoutError);
    expect(read).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    ['invalid_grant', '{"error":"invalid_grant"}', 'AuthExpiredError'],
    ['ordinary rejection', '{"error":"invalid_client"}', 'HttpError'],
    ['non-JSON rejection', '<html>proxy failure</html>', 'HttpError'],
  ])('cleans up its listener and timer after a timely %s', async (_, value, errorName) => {
    const { request, fetch } = requestHarness();
    const body = deferred<string>();
    const response = new Response('', { status: 400 });
    jest.spyOn(response, 'text').mockReturnValue(body.promise);
    const work = refresh(fetch).catch((error: unknown) => error);
    const signal = fetch.mock.calls[0][1]!.signal!;
    const add = jest.spyOn(signal, 'addEventListener');
    const remove = jest.spyOn(signal, 'removeEventListener');
    request.resolve(response);
    await jest.advanceTimersByTimeAsync(9_000);
    expect(add).toHaveBeenCalledTimes(1);
    body.resolve(value);
    await expect(work).resolves.toMatchObject({ name: errorName });
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
    expect(signal.aborted).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(signal.aborted).toBe(false);
  });
});
