import { AuthExpiredError, HttpError, RateLimitedError } from '@/core/errors';
import type { Credential } from '@/core/types';
import { copilotPlugin } from '@/providers/copilot';
import { ctxWith, fakeFetch, NOW, type FakeRoute } from '@/test-utils/fetch';

const INTERNAL = 'https://api.github.com/copilot_internal/user';
const USER = 'https://api.github.com/user';
const BILLING =
  'https://api.github.com/users/octo/settings/billing/premium_request/usage?year=2026&month=10';
const credential: Credential = { type: 'apiKey', key: 'github-token' };
const billing = { usageItems: [{ sku: 'Copilot Premium Request', grossQuantity: 12 }] };
const fetchUsage = (fetch: typeof globalThis.fetch) =>
  copilotPlugin().fetchUsage('a', credential, ctxWith(fetch));

describe('Copilot HTTP fallback and rate limits', () => {
  it.each([403, 404, 500, 503])('uses billing after an internal HTTP %s', async (status) => {
    const f = fakeFetch({
      [INTERNAL]: { status, json: { message: 'Endpoint unavailable' } },
      [USER]: { json: { login: 'octo' } },
      [BILLING]: { json: billing },
    });
    const result = await fetchUsage(f.fetch);
    expect(result.status).toEqual({ type: 'ok' });
    expect(result.meters[0].kind).toEqual({
      type: 'amount',
      used: 12,
      limit: undefined,
      unit: 'requests',
    });
    expect(f.calls.map(({ url }) => url)).toEqual([INTERNAL, USER, BILLING]);
  });

  it.each<Record<string, FakeRoute>>([
    { [USER]: { status: 403 } },
    { [USER]: { json: {} } },
    { [USER]: { json: { login: 'octo' } }, [BILLING]: { json: {} } },
  ])('preserves the primary HTTP failure when billing cannot supply usage (%p)', async (routes) => {
    const f = fakeFetch({ [INTERNAL]: { status: 503 }, ...routes });
    await expect(fetchUsage(f.fetch)).rejects.toMatchObject({ name: 'HttpError', status: 503 });
  });

  it('leaves an ordinary forbidden response body unread and treats it as an HTTP error', async () => {
    const response = new Response(JSON.stringify({ message: 'Requires billing scope' }), {
      status: 403,
    });
    const fetch = jest.fn().mockResolvedValueOnce(response).mockResolvedValueOnce(new Response('{}'));
    await expect(fetchUsage(fetch)).rejects.toBeInstanceOf(HttpError);
    expect(response.bodyUsed).toBe(false);
    expect(await response.text()).toContain('Requires billing scope');
  });

  it.each([
    ['secondary rate limit', {}, { message: 'You have exceeded a secondary rate limit.' }, undefined],
    ['primary rate limit', {}, { message: 'API rate limit exceeded for user.' }, undefined],
    ['Retry-After seconds', { 'retry-after': '120' }, {}, 120_000],
    [
      'Retry-After date',
      { 'retry-after': new Date(NOW.getTime() + 120_000).toUTCString() },
      {},
      120_000,
    ],
  ] as const)('recognizes HTTP 403 %s before trying billing', async (_, headers, json, retryAfterMs) => {
    const f = fakeFetch({ [INTERNAL]: { status: 403, headers, json } });
    await expect(fetchUsage(f.fetch)).rejects.toMatchObject({
      name: 'RateLimitedError',
      retryAfterMs,
    });
    expect(f.calls.map(({ url }) => url)).toEqual([INTERNAL]);
  });

  it.each([USER, BILLING])('propagates secondary rate limits from the fallback %s', async (url) => {
    const f = fakeFetch({
      [INTERNAL]: { status: 404 },
      [USER]: { json: { login: 'octo' } },
      [url]: { status: 403, json: { message: 'You have exceeded a secondary rate limit.' } },
    });
    await expect(fetchUsage(f.fetch)).rejects.toBeInstanceOf(RateLimitedError);
    expect(f.calls.map(({ url: called }) => called)).toEqual(
      url === USER ? [INTERNAL, USER] : [INTERNAL, USER, BILLING],
    );
  });

  it('propagates a normal 429 from billing with its Retry-After', async () => {
    const f = fakeFetch({
      [INTERNAL]: { json: {} },
      [USER]: { json: { login: 'octo' } },
      [BILLING]: { status: 429, headers: { 'retry-after': '90' } },
    });
    await expect(fetchUsage(f.fetch)).rejects.toMatchObject({
      name: 'RateLimitedError',
      retryAfterMs: 90_000,
    });
  });

  it('keeps a rejected token expired without calling fallback', async () => {
    const f = fakeFetch({ [INTERNAL]: { status: 401 } });
    await expect(fetchUsage(f.fetch)).rejects.toBeInstanceOf(AuthExpiredError);
    expect(f.calls).toHaveLength(1);
  });

  it('propagates primary network failures without calling fallback', async () => {
    const failure = new TypeError('Network request failed');
    const fetch = jest.fn().mockRejectedValue(failure);
    await expect(fetchUsage(fetch)).rejects.toBe(failure);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
