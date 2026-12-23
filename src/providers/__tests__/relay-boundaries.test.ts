import {
  ADAPTERS,
  adapterFor,
  createContext,
  htmlTitle,
  inspectProvider,
  isPrivateHost,
  newApiDisplay,
  probe,
  refreshBilling,
  type RelayType,
} from '@/providers/relay/inspect';

const base = 'https://relay.test';
const routeContext = (routes: Record<string, unknown>, userId?: string) =>
  createContext(
    base,
    'key',
    jest.fn().mockImplementation(async (url) => {
      const path = String(url).replace(base, '');
      if (!(path in routes)) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(routes[path]));
    }),
    1000,
    userId,
  );
const billing = (type: RelayType, routes: Record<string, unknown>, userId?: string) =>
  adapterFor(type)!.billing(routeContext(routes, userId));

describe('relay probe transport and metadata boundaries', () => {
  afterEach(() => jest.useRealTimers());

  it('recognizes all local network forms without treating public hosts as private', () => {
    expect(isPrivateHost('child.localhost')).toBe(true);
    expect(isPrivateHost('169.254.1.1')).toBe(true);
    expect(isPrivateHost('172.1.1.1')).toBe(false);
    expect(isPrivateHost('8.254.1.1')).toBe(false);
  });

  it('caches identical requests but separates differing extra header sets', async () => {
    const fetch = jest.fn().mockResolvedValue(new Response(''));
    const ctx = createContext(base, 'key', fetch);
    const first = probe(ctx, '/', false, { Z: 'z', A: 'a' });
    expect(probe(ctx, '/', false, { A: 'a', Z: 'z' })).toBe(first);
    await expect(first).resolves.toMatchObject({
      status: 200,
      json: undefined,
      text: '',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(htmlTitle(undefined)).toBeUndefined();
    expect(htmlTitle('<title>  </title>')).toBeUndefined();
    expect(htmlTitle('<title>&quot;AI&#39;s&quot;</title>')).toBe('"AI\'s"');
  });

  it('settles an aborted request as an unavailable probe', async () => {
    jest.useFakeTimers();
    const fetch = jest.fn(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const pending = probe(createContext(base, 'key', fetch, 5), '/slow', true);
    await jest.advanceTimersByTimeAsync(5);
    await expect(pending).resolves.toEqual({ status: 0 });
  });

  it('handles an empty adapter registry gracefully', async () => {
    const saved = ADAPTERS.splice(0);
    try {
      const result = await inspectProvider({
        baseUrl: base,
        apiKey: 'key',
        fetch: routeContext({}).fetch,
      });
      expect(result.provider).toMatchObject({ type: 'unknown', confidence: 0 });
      expect(result.billing.supported).toBe(false);
    } finally {
      ADAPTERS.push(...saved);
    }
  });

  it('ignores malformed saved adapters and empty user IDs during redetection', async () => {
    const ctx = routeContext({});
    const result = await refreshBilling({
      baseUrl: base,
      apiKey: 'key',
      adapter: 'removed',
      userId: ' ',
      fetch: ctx.fetch,
    });
    expect(result).toMatchObject({
      adapter: 'unknown',
      billing: { supported: false },
      keyRejected: false,
    });
  });
});

describe('relay billing shape boundaries', () => {
  it('handles partial or unlimited New API quota rows without inventing absent amounts', async () => {
    expect(
      await billing('new-api', {
        '/api/usage/token/': {
          object: 'token_usage',
          unlimited_quota: true,
          total_used: '1',
        },
      }),
    ).toMatchObject({
      supported: true,
      unlimited: true,
      total: undefined,
      remaining: undefined,
      used: 0.000002,
    });
    expect(
      await billing('new-api', {
        '/api/usage/token/': { object: 'token_usage' },
      }),
    ).toMatchObject({ supported: false });
    expect(
      await billing('new-api', {
        '/api/usage/token/': { object: 'different' },
      }),
    ).toEqual({ supported: false });
  });

  it('defaults malformed or incomplete display metadata to honest USD amounts', () => {
    expect(newApiDisplay(undefined)).toEqual({
      currency: 'USD',
      factor: 1 / 500000,
    });
    for (const data of [
      { quota_display_type: 'CNY', usd_exchange_rate: -1 },
      { quota_display_type: 'CUSTOM' },
      { quota_display_type: 'CUSTOM', custom_currency_exchange_rate: -1 },
      { quota_display_type: 'CUSTOM', custom_currency_exchange_rate: 1 },
      { quota_per_unit: ' ' },
      { quota_per_unit: 'invalid' },
      { quota_per_unit: NaN },
    ])
      expect(newApiDisplay(data).currency).toBe('USD');
  });

  it('uses account-wide usage even when only used quota is available', async () => {
    expect(await billing('new-api', { '/api/user/self': { used_quota: 500000 } }, '42')).toEqual({
      supported: true,
      currency: 'USD',
      used: 1,
    });
    expect(
      await billing('one-api', { '/api/user/self': { quota: null, used_quota: null } }, '42'),
    ).toEqual({ supported: false });
    expect(await billing('one-api', {}, '42')).toEqual({ supported: false });
    const score = await adapterFor('one-api')!.detect(
      routeContext({ '/api/user/self': { used_quota: '1' } }, '42'),
    );
    expect(score).toBe(20);
    expect(await adapterFor('one-api')!.detect(routeContext({ '/api/user/self': {} }, '42'))).toBe(
      0,
    );
  });

  it('computes missing Sub2API amounts only from available numeric values', async () => {
    expect(await billing('sub2api', {})).toEqual({ supported: false });
    expect(await billing('sub2api', { '/v1/usage': {} })).toEqual({
      supported: false,
    });
    expect(
      await billing('sub2api', {
        '/v1/usage': { quota: { limit: 10, remaining: 8 } },
      }),
    ).toMatchObject({ total: 10, used: 2, remaining: 8 });
    expect(
      await billing('sub2api', {
        '/v1/usage': { quota: { limit: 10, used: 2 } },
      }),
    ).toMatchObject({ total: 10, used: 2, remaining: 8 });
    expect(await billing('sub2api', { '/v1/usage': { quota: { limit: 10 } } })).toMatchObject({
      total: 10,
      used: undefined,
      remaining: undefined,
    });
    expect(
      await billing('sub2api', {
        '/v1/usage': { usage: { total: { cost: 1 } }, unit: 'CNY' },
      }),
    ).toMatchObject({ used: 1, remaining: undefined, currency: 'CNY' });
    expect(
      await adapterFor('sub2api')!.detect(
        routeContext({ '/v1/usage': { usage: {} }, '/v1/sub2api/billing': {} }),
      ),
    ).toBe(80);
    expect(await adapterFor('sub2api')!.detect(routeContext({ '/v1/usage': { quota: {} } }))).toBe(
      30,
    );
  });

  it('keeps unknown dashboard usage absent and represents huge allowances as unlimited', async () => {
    expect(
      await billing('one-api', {
        '/v1/dashboard/billing/subscription': { system_hard_limit_usd: '10' },
      }),
    ).toMatchObject({
      supported: true,
      total: 10,
      used: undefined,
      remaining: undefined,
    });
    expect(
      await billing('one-api', {
        '/v1/dashboard/billing/subscription': { hard_limit_usd: 100000000 },
        '/v1/dashboard/billing/usage': { total_usage: 100 },
      }),
    ).toMatchObject({
      unlimited: true,
      total: undefined,
      remaining: undefined,
      used: 1,
    });
  });

  it.each([null, 3, {}, { info: 3 }, { info: {} }])(
    'rejects unrecognized LiteLLM info: %p',
    async (value) => {
      const ctx = routeContext({ '/key/info': value });
      expect(await adapterFor('litellm')!.detect(ctx)).toBe(0);
      expect(await adapterFor('litellm')!.billing(ctx)).toEqual({
        supported: false,
      });
    },
  );

  it('detects descriptive LiteLLM keys without spend and reads budgets with omitted spend', async () => {
    for (const info of [{ key_alias: 'team' }, { key_name: 'name' }, { max_budget: 10 }])
      expect(await adapterFor('litellm')!.detect(routeContext({ '/key/info': { info } }))).toBe(80);
    expect(await billing('litellm', { '/key/info': { info: { max_budget: 10 } } })).toEqual({
      supported: true,
      currency: 'USD',
      total: 10,
      used: 0,
      remaining: 10,
    });
    expect(await billing('litellm', { '/key/info': { info: { spend: 1 } } })).toEqual({
      supported: true,
      currency: 'USD',
      unlimited: true,
      used: 1,
    });
  });

  it('recognizes forks from status field names and handles absent model lists', async () => {
    expect(
      await adapterFor('veloera')!.detect(routeContext({ '/api/status': { veloera: true } })),
    ).toBe(80);
    expect(await adapterFor('openai-compatible')!.detect(routeContext({ '/v1/models': {} }))).toBe(
      0,
    );
  });
});
