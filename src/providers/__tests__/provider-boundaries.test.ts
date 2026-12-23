import { AuthExpiredError } from '@/core/errors';
import type { Credential, FetchContext } from '@/core/types';
import { tokenCredential } from '@/providers/antigravity/auth';
import { parseBuckets, parseModels, parseSummary } from '@/providers/antigravity';
import { clinePlugin, passMeters, planInfo, unwrapCline } from '@/providers/cline';
import { codexPlugin } from '@/providers/codex';
import { metersFromBilling, metersFromInternal, copilotPlugin } from '@/providers/copilot';
import {
  anthropicPlatformPlugin,
  openaiPlatformPlugin,
  spendMeters,
} from '@/providers/platform-costs';
import { relayMeters, relayPlugin } from '@/providers/relay';
import { getRelayMetas } from '@/providers/relay/meta';
import { NOW } from '@/test-utils/fetch';

const key: Credential = { type: 'apiKey', key: ' admin ' };
const context = (bodies: unknown[]): FetchContext & { fetch: jest.Mock } => ({
  fetch: jest.fn().mockImplementation(async () => new Response(JSON.stringify(bodies.shift()))),
  now: () => NOW,
});

describe('organisation spend response boundaries', () => {
  it.each([openaiPlatformPlugin, anthropicPlatformPlugin])(
    'rejects non-admin credentials before sending a request',
    async (factory) => {
      for (const credential of [
        { type: 'oauth', accessToken: 't' },
        { type: 'apiKey', key: ' ' },
      ] as Credential[]) {
        const ctx = context([]);
        await expect(factory().fetchUsage('a', credential, ctx)).rejects.toBeInstanceOf(
          AuthExpiredError,
        );
        expect(ctx.fetch).not.toHaveBeenCalled();
      }
    },
  );

  it('rejects unknown OpenAI envelopes and ignores malformed individual amount rows', async () => {
    expect((await openaiPlatformPlugin().fetchUsage('a', key, context([null]))).status.type).toBe(
      'unsupported',
    );
    const ctx = context([
      {
        data: [
          {},
          {
            results: [{}, { amount: { value: 'bad' } }, { amount: { value: '2.25' } }],
          },
        ],
        has_more: true,
        next_page: 3,
      },
    ]);
    const result = await openaiPlatformPlugin().fetchUsage('a', key, ctx);
    expect(result.meters[0].kind).toEqual({
      type: 'amount',
      used: 2.25,
      unit: 'USD',
    });
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
  });

  it('bounds OpenAI pagination at four pages even when the server never ends it', async () => {
    const ctx = context(
      Array.from({ length: 4 }, (_, index) => ({
        data: [{ results: [{ amount: { value: 1 } }] }],
        has_more: true,
        next_page: String(index),
      })),
    );
    const result = await openaiPlatformPlugin().fetchUsage('a', key, ctx);
    expect(result.meters[0].kind).toMatchObject({ used: 4 });
    expect(ctx.fetch).toHaveBeenCalledTimes(4);
    expect(String(ctx.fetch.mock.calls[1][0])).toContain('page=0');
  });

  it('continues Anthropic pagination while rejecting invalid dates, currencies and amounts safely', async () => {
    const ctx = context([
      {
        data: [
          { results: [{ amount: '100' }, { amount: 'not-money' }] },
          {
            starting_at: 'invalid',
            results: [{ amount: '50', currency: 'eur' }],
          },
          {},
        ],
        has_more: true,
        next_page: 'p2',
      },
      {
        data: [
          {
            starting_at: NOW.toISOString(),
            results: [{ amount: '25', currency: 'usd' }],
          },
        ],
        has_more: true,
        next_page: null,
      },
    ]);
    const result = await anthropicPlatformPlugin().fetchUsage('a', key, ctx);
    expect(result.meters.map((meter) => meter.kind)).toEqual([
      { type: 'amount', used: 1.75, unit: 'USD' },
      { type: 'amount', used: 0.25, unit: 'USD' },
    ]);
    expect(String(ctx.fetch.mock.calls[1][0])).toContain('page=p2');
  });

  it('bounds Anthropic pagination and supplies a currency when every bucket omits it', async () => {
    const ctx = context(
      Array.from({ length: 4 }, (_, index) => ({
        data: [],
        has_more: true,
        next_page: String(index),
      })),
    );
    expect(
      (await anthropicPlatformPlugin().fetchUsage('a', key, ctx)).meters[0].kind,
    ).toMatchObject({ used: 0, unit: 'USD' });
    expect(ctx.fetch).toHaveBeenCalledTimes(4);
    expect(spendMeters([{ start: 0, amount: 1, currency: '' }], NOW)[0].kind).toMatchObject({
      unit: 'USD',
    });
  });
});

describe('Cline defensive parsing', () => {
  it('rejects scalar and broken envelopes and ignores invalid limits', () => {
    expect(unwrapCline(null)).toBeUndefined();
    expect(unwrapCline(4)).toBeUndefined();
    expect(unwrapCline({ success: true, data: null })).toBeUndefined();
    expect(unwrapCline({ success: true, data: 3 })).toBeUndefined();
    expect(passMeters(3)).toEqual([]);
    expect(
      passMeters({
        limits: [
          null,
          3,
          { type: 5 },
          { type: 'weekly', percentUsed: NaN },
          { type: 'weekly', percentUsed: -1, resetsAt: 'invalid' },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        id: 'weekly',
        kind: { type: 'percent', used: 0 },
        resetsAt: undefined,
      }),
    ]);
    expect(planInfo({ plan: 3 })).toEqual({
      plan: undefined,
      renewsAt: undefined,
    });
    expect(planInfo({ plan: { name: 'Fallback' }, cancelAt: 3 })).toEqual({
      plan: 'Fallback',
      renewsAt: undefined,
    });
  });

  it('handles missing user identity and ignores malformed organization entries', async () => {
    expect((await clinePlugin().fetchUsage('a', key, context([{}]))).status.type).toBe(
      'unsupported',
    );
    const ctx = context([
      {
        id: 'u',
        organizations: [
          null,
          3,
          { active: true },
          { active: true, organizationId: 3 },
          { active: true, organizationId: 'org' },
        ],
      },
      { balance: 1 },
      {},
      {},
    ]);
    expect((await clinePlugin().fetchUsage('a', key, ctx)).plan).toBeUndefined();
    expect(String(ctx.fetch.mock.calls[1][0])).toContain('/organizations/org/balance');
  });

  it('propagates rejected optional-resource authentication and rejects an empty credential', async () => {
    const ctx = context([{ id: 'u' }]);
    ctx.fetch
      .mockImplementationOnce(async () => new Response(JSON.stringify({ id: 'u' })))
      .mockResolvedValue(new Response('{}', { status: 401 }));
    await expect(clinePlugin().fetchUsage('a', key, ctx)).rejects.toBeInstanceOf(AuthExpiredError);
    await expect(
      clinePlugin().fetchUsage('a', { type: 'apiKey', key: '' }, context([])),
    ).rejects.toBeInstanceOf(AuthExpiredError);
    await expect(
      clinePlugin().fetchUsage('a', { type: 'oauth', accessToken: 't' }, context([])),
    ).rejects.toBeInstanceOf(AuthExpiredError);
  });
});

describe('quota metadata and fallback response boundaries', () => {
  it('rejects invalid Antigravity refresh tokens and ignores disabled or missing quota groups', () => {
    expect(() => tokenCredential({ access_token: 'a', expires_in: 1 }, 0)).toThrow('rejected');
    expect(() =>
      tokenCredential({ access_token: 'a', expires_in: 1 }, 0, {
        type: 'apiKey',
        key: 'k',
      }),
    ).toThrow('rejected');
    expect(
      parseSummary({
        code: 'OK',
        summary: {
          groups: [
            {
              name: 'Group',
              buckets: [{ id: 'q', name: 'Quota', remaining: { value: 0.5 } }],
            },
          ],
        },
      }),
    ).toEqual([]);
    expect(
      parseSummary({
        groups: [
          {
            name: 'Group',
            buckets: [{ id: 'q', remaining: { case: 'remainingFraction', value: 0.4 } }],
          },
        ],
      })[0].kind,
    ).toEqual({ type: 'percent', used: 60 });
    expect(
      parseBuckets({
        buckets: [
          { modelId: 'same', remainingFraction: 0.2 },
          { modelId: 'same', remainingFraction: 0.9 },
        ],
      }),
    ).toHaveLength(1);
    expect(parseModels({ models: { missing: {} } })).toEqual([]);
  });

  it('parses string quotas, undefined SKU and billing records without numeric quantities', () => {
    expect(
      metersFromInternal({
        quota_snapshots: {
          chat: { entitlement: '10', remaining: '3' },
          completions: { entitlement: ' ', percent_remaining: '25' },
        },
      }).meters.map((meter) => meter.kind),
    ).toEqual([
      { type: 'amount', used: 7, limit: 10, unit: 'requests' },
      { type: 'percent', used: 75 },
    ]);
    expect(metersFromBilling({ usageItems: [{}, { sku: 'premium' }] })[0].kind).toMatchObject({
      used: 0,
    });
  });

  it('keeps a billing fallback usable when Copilot omits the plan', async () => {
    const result = await copilotPlugin().fetchUsage(
      'a',
      { type: 'oauth', accessToken: 'token' },
      context([{}, { login: 'user' }, { usageItems: [{ sku: 'premium', grossQuantity: 2 }] }]),
    );
    expect(result.plan).toBeUndefined();
    expect(result.meters[0].kind).toMatchObject({ used: 2, limit: undefined });
    expect(
      (await copilotPlugin().fetchUsage('a', { type: 'session', cookies: {} }, context([]))).status
        .type,
    ).toBe('authExpired');
    expect((await copilotPlugin().fetchUsage('a', key, context([{}, {}]))).status.type).toBe(
      'unsupported',
    );
  });

  it('uses stored Codex subscription dates and safely accepts non-OAuth usage credentials', async () => {
    const body = { rate_limit: { primary_window: { used_percent: 2 } } };
    const cred: Credential = {
      type: 'oauth',
      accessToken: 't',
      subscriptionUntil: NOW.getTime(),
    };
    expect((await codexPlugin().fetchUsage('a', cred, context([body]))).renewsAt).toBe(
      NOW.toISOString(),
    );
    expect((await codexPlugin().fetchUsage('a', key, context([body]))).renewsAt).toBeUndefined();
  });

  it('represents relays with only used quota and ignores invalid saved diagnostics', async () => {
    expect(relayMeters({ supported: true, used: 2 })).toEqual([
      expect.objectContaining({
        kind: { type: 'amount', used: 2, unit: 'USD' },
      }),
    ]);
    expect(relayMeters({ supported: true, total: 10 })).toEqual([
      expect.objectContaining({
        kind: { type: 'amount', used: 0, limit: 10, unit: 'USD' },
      }),
    ]);
    expect(relayMeters({ supported: true })).toEqual([]);
    for (const cred of [
      { type: 'oauth', accessToken: 't' },
      { type: 'apiKey', key: '' },
      { type: 'apiKey', key: 'k' },
    ] as Credential[]) {
      await expect(relayPlugin().fetchUsage('a', cred, context([]))).rejects.toBeInstanceOf(
        AuthExpiredError,
      );
    }
    for (const raw of [
      null,
      [],
      { invalid: { checkedAt: NaN } },
      { invalid: { checkedAt: 'today' } },
    ]) {
      await expect(
        getRelayMetas({ settings: { getJson: async () => raw } } as never),
      ).resolves.toEqual({});
    }
  });
});
