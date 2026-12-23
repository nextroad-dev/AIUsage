import { AuthExpiredError, HttpError, RateLimitedError } from '@/core/errors';
import { runSpec, type HttpProviderSpec } from '@/core/spec-engine';
import { isConnectableProvider, providerById, supportsCredential } from '@/providers/registry';
import { specs } from '@/providers/specs';
import { ctxWith, fakeFetch } from '@/test-utils/fetch';
import { providerIcons } from '@/ui/provider-icons';

const key = { type: 'apiKey', key: 'synthetic-test-key' } as const;

interface BalanceCase {
  spec: HttpProviderSpec;
  url: string;
  method: 'GET' | 'POST';
  header: string;
  token: string;
  body: (value: unknown) => unknown;
  scale: number;
}

const cases: BalanceCase[] = [
  {
    spec: specs.nanoGpt,
    url: 'https://api.nano-gpt.com/api/check-balance',
    method: 'POST',
    header: 'x-api-key',
    token: key.key,
    body: (value) => ({ usd_balance: value }),
    scale: 1,
  },
  {
    spec: specs.novita,
    url: 'https://api.novita.ai/openapi/v1/billing/balance/detail',
    method: 'GET',
    header: 'Authorization',
    token: `Bearer ${key.key}`,
    body: (value) => ({ availableBalance: value }),
    scale: 10000,
  },
  {
    spec: specs.venice,
    url: 'https://api.venice.ai/api/v1/api_keys/rate_limits',
    method: 'GET',
    header: 'Authorization',
    token: `Bearer ${key.key}`,
    body: (value) => ({ data: { balances: { USD: value } } }),
    scale: 1,
  },
  {
    spec: specs.aimlApi,
    url: 'https://api.aimlapi.com/v2/billing',
    method: 'GET',
    header: 'Authorization',
    token: `Bearer ${key.key}`,
    body: (value) => ({ current_balance: value, currency: 'USD' }),
    scale: 1,
  },
  {
    spec: specs.vercelAiGateway,
    url: 'https://ai-gateway.vercel.sh/v1/credits',
    method: 'GET',
    header: 'Authorization',
    token: `Bearer ${key.key}`,
    body: (value) => ({ balance: value }),
    scale: 1,
  },
];

const run = (c: BalanceCase, json: unknown) =>
  runSpec(c.spec, 'account', key, ctxWith(fakeFetch({ [c.url]: { json } }).fetch));

describe.each(cases)('$spec.id read-only balance contract', (c) => {
  it('makes exactly one documented request, with API key auth and no body', async () => {
    const route = fakeFetch({ [c.url]: { json: c.body('10000') } });
    const fetch = jest.fn(route.fetch);
    await runSpec(c.spec, 'account', key, ctxWith(fetch));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      c.url,
      expect.objectContaining({
        method: c.method,
        headers: { Accept: 'application/json', [c.header]: c.token },
        body: undefined,
      }),
    );
    expect(c.spec.requests).toHaveLength(1);
    expect(c.spec.requests[0].optional).not.toBe(true);
  });

  it.each(['129.46956147', 2.5, '0', 0, '-25000', -1])(
    'preserves numeric/string/zero/negative balance %p with documented scaling',
    async (value) => {
      const snapshot = await run(c, c.body(value));
      expect(snapshot.status).toEqual({ type: 'ok' });
      expect(snapshot.meters).toHaveLength(1);
      expect(snapshot.meters[0].kind).toEqual({
        type: 'balance',
        value: Number(value) / c.scale,
        unit: 'USD',
      });
      expect(snapshot.meters[0].resetsAt).toBeUndefined();
      expect(snapshot.renewsAt).toBeUndefined();
    },
  );

  it.each([undefined, null, '', '   ', 'not a number', 'NaN', 'Infinity', true, {}, []])(
    'does not invent a balance for missing/invalid/null field %p',
    async (value) => {
      expect(await run(c, c.body(value))).toMatchObject({
        status: { type: 'unsupported' },
        meters: [],
      });
    },
  );

  it.each([{}, null, { renamed_balance: 123 }])(
    'rejects unknown response shape %p',
    async (json) => {
      expect((await run(c, json)).status).toEqual({ type: 'unsupported' });
    },
  );

  it.each([401, 403, 429])(
    'propagates HTTP %i without extra requests or fake success',
    async (status) => {
      const route = fakeFetch({
        [c.url]: {
          status,
          headers: { 'Retry-After': '30' },
          json: c.body('999'),
        },
      });
      const fetch = jest.fn(route.fetch);
      const result = runSpec(c.spec, 'account', key, ctxWith(fetch));
      if (status === 401) await expect(result).rejects.toBeInstanceOf(AuthExpiredError);
      else if (status === 403) {
        await expect(result).rejects.toBeInstanceOf(HttpError);
        await expect(result).rejects.toMatchObject({ status: 403 });
      } else {
        await expect(result).rejects.toBeInstanceOf(RateLimitedError);
        await expect(result).rejects.toMatchObject({ retryAfterMs: 30000 });
      }
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the existing API-key connection and built-in icon fallback', () => {
    const provider = providerById(c.spec.id);
    expect(isConnectableProvider(provider)).toBe(true);
    expect(provider).toMatchObject({
      automation: 'spec',
      auth: ['apiKey'],
      spec: c.spec,
    });
    expect(provider?.connect).toBeUndefined();
    expect(supportsCredential(c.spec.id, 'apiKey', key)).toBe(true);
    expect(
      supportsCredential(c.spec.id, 'oauthPkce', {
        type: 'oauth',
        accessToken: 'x',
      }),
    ).toBe(false);
    expect(providerIcons[c.spec.id]).toBeUndefined();
  });
});

it('NanoGPT uses USD only, not Nano currency or subscription quota', async () => {
  const snapshot = await run(cases[0], {
    usd_balance: '1',
    nano_balance: '99',
    quota: 500,
  });
  expect(snapshot.meters.map((m) => m.kind)).toEqual([{ type: 'balance', value: 1, unit: 'USD' }]);
  expect((await run(cases[0], { nano_balance: '99' })).status).toEqual({
    type: 'unsupported',
  });
});

it('Novita converts availableBalance from 1/10000 USD without adding overlapping components', async () => {
  const snapshot = await run(cases[1], {
    availableBalance: '10000',
    cashBalance: '8000',
    creditLimit: '4000',
    pendingCharges: '1000',
    outstandingInvoices: '1000',
  });
  expect(snapshot.meters.map((m) => m.kind)).toEqual([{ type: 'balance', value: 1, unit: 'USD' }]);
  expect((await run(cases[1], { cashBalance: '8000', creditLimit: '4000' })).meters).toEqual([]);
});

it.each(['25.5', 0, '-2', null, 'invalid'])(
  'Venice keeps DIEM %p distinct from USD and ignores unverified reset semantics',
  async (diem) => {
    const snapshot = await run(cases[2], {
      data: {
        balances: { USD: 0, DIEM: diem, BUNDLED_CREDITS: 999 },
        nextEpochBegins: '2026-11-01T00:00:00Z',
      },
    });
    const valid = diem !== null && diem !== 'invalid';
    expect(snapshot.meters.map((m) => [m.id, m.kind])).toEqual([
      ['balance_usd', { type: 'balance', value: 0, unit: 'USD' }],
      ...(valid ? [['balance_diem', { type: 'balance', value: Number(diem), unit: 'DIEM' }]] : []),
    ]);
    expect(snapshot.meters.every((m) => m.resetsAt === undefined)).toBe(true);
    expect(snapshot.renewsAt).toBeUndefined();
  },
);

it('Venice can report DIEM alone without converting it to dollars', async () => {
  const snapshot = await run(cases[2], { data: { balances: { DIEM: 1 } } });
  expect(snapshot.meters.map((m) => m.kind)).toEqual([{ type: 'balance', value: 1, unit: 'DIEM' }]);
});

it('AI/ML API reads only current_balance, not deprecated credits or detailed billing data', async () => {
  const snapshot = await run(cases[3], {
    current_balance: 123.45,
    currency: 'USD',
    credits: 999,
  });
  expect(snapshot.meters.map((m) => m.kind)).toEqual([
    { type: 'balance', value: 123.45, unit: 'USD' },
  ]);
  expect((await run(cases[3], { credits: 999, balance: 99 })).meters).toEqual([]);
});

it('Vercel balance is already remaining USD: never subtract lifetime spend or include Token Pass', async () => {
  const snapshot = await run(cases[4], {
    balance: '95.50',
    total_used: '200.00',
    total_credits: '999',
    token_pass: { remaining: '12.34', resets_at: '2026-12-01T00:00:00Z' },
  });
  expect(snapshot.meters.map((m) => m.kind)).toEqual([
    { type: 'balance', value: 95.5, unit: 'USD' },
  ]);
  expect(snapshot.meters[0].resetsAt).toBeUndefined();
  expect((await run(cases[4], { total_used: '200', total_credits: '999' })).status).toEqual({
    type: 'unsupported',
  });
});
