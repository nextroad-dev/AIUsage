import type { HttpProviderSpec } from '@/core/spec-engine';
import {
  clearCustomSpecs,
  CUSTOM_SPEC_ID,
  CUSTOM_SPEC_TEMPLATES,
  customSpecPlugin,
  deleteCustomSpec,
  getCustomSpec,
  getCustomSpecs,
  MAX_EXPR_DEPTH,
  parseCustomSpecJson,
  setCustomSpec,
} from '@/providers/custom-spec';
import { migrate } from '@/db/migrations';
import { createRepos, type Repos } from '@/db/repos';
import { ctxWith, fakeFetch, NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

const baseSpec = (over: Record<string, unknown> = {}) => ({
  auth: { type: 'bearer' },
  requests: [{ name: 'usage', url: 'https://api.example.com/v1/usage' }],
  meters: [
    {
      id: 'usage',
      label: 'Usage',
      kind: 'percent',
      from: 'usage',
      percent: 'data.percent',
    },
  ],
  ...over,
});

const parse = (value: unknown) => parseCustomSpecJson(JSON.stringify(value));

const requestWithUrl = (url: string, extra: Record<string, unknown> = {}) =>
  parse(
    baseSpec({
      requests: [{ name: 'usage', url }],
      ...extra,
    }),
  );

const nestedExpr = (levels: number) => {
  let expr: unknown = 'data.used';
  for (let i = 0; i < levels; i++) expr = { add: [expr, 1] };
  return expr;
};

async function setupRepos(): Promise<Repos> {
  const db = memoryDriver();
  await migrate(db);
  return createRepos(db);
}

describe('parseCustomSpecJson', () => {
  it('accepts every starter template and forces the custom-spec provider id', () => {
    expect(CUSTOM_SPEC_TEMPLATES).toHaveLength(3);
    expect(CUSTOM_SPEC_TEMPLATES.map((t) => t.id)).toEqual(['balance', 'quota', 'percent']);
    for (const t of CUSTOM_SPEC_TEMPLATES) {
      expect(t.title).toBeTruthy();
      expect(t.description).toBeTruthy();
      const res = parseCustomSpecJson(t.json);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.spec.id).toBe(CUSTOM_SPEC_ID);
      expect(res.defaultName).toBeTruthy();
      expect(res.spec.requests.length).toBeGreaterThan(0);
      expect(res.spec.meters.length).toBeGreaterThan(0);
    }
    const kinds = CUSTOM_SPEC_TEMPLATES.map((t) => {
      const res = parseCustomSpecJson(t.json);
      return res.ok ? res.spec.meters[0].kind : undefined;
    });
    expect(kinds).toEqual(['balance', 'amount', 'percent']);
  });

  it('parses a full spec with variants, plan, renewals and nested expressions', () => {
    const res = parse(
      baseSpec({
        id: 'ignored-id',
        name: '  My Service  ',
        auth: { type: 'header', name: 'X-API-Key', prefix: 'Key ' },
        variants: {
          intl: { host: 'api.example.com', currency: 'USD' },
          cn: { host: 'api.example.cn', currency: 'CNY' },
        },
        defaultVariant: 'intl',
        requests: [
          {
            name: 'usage',
            url: 'https://{host}/v1/usage',
            method: 'POST',
            body: { lean: true },
            headers: { 'X-Client': 'AIUsage' },
            optional: false,
          },
          { name: 'account', url: 'https://{host}/v1/account', optional: true },
        ],
        meters: [
          {
            id: 'session',
            label: 'Session',
            kind: 'amount',
            from: 'usage',
            each: { path: 'data.items', where: { kind: 'session' } },
            idBy: { field: 'window', map: { '1': 'session' }, labels: { session: 'Session' } },
            requires: ['data.items'],
            used: { coalesce: ['used', { sub: ['limit', 'remaining'] }, 0] },
            limit: { add: ['limit', 0] },
            unit: '{currency}',
            resetsAt: '$root.reset_at',
            modelFrom: 'model',
            model: 'default-model',
            resetsInSeconds: { div: [60, 2] },
          },
        ],
        plan: { from: 'account', path: 'plan.name' },
        renewsAt: { from: 'account', path: 'plan.renews_at' },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.defaultName).toBe('My Service');
    expect(res.spec.id).toBe(CUSTOM_SPEC_ID);
    expect(res.spec.auth).toEqual({ type: 'header', name: 'X-API-Key', prefix: 'Key ' });
    expect(res.spec.variants).toEqual({
      intl: { host: 'api.example.com', currency: 'USD' },
      cn: { host: 'api.example.cn', currency: 'CNY' },
    });
    expect(res.spec.defaultVariant).toBe('intl');
    expect(res.spec.requests[0]).toMatchObject({
      name: 'usage',
      method: 'POST',
      body: { lean: true },
      headers: { 'X-Client': 'AIUsage' },
      optional: false,
    });
    expect(res.spec.meters[0].used).toEqual({
      coalesce: ['used', { sub: ['limit', 'remaining'] }, 0],
    });
    expect(res.spec.meters[0].limit).toEqual({ add: ['limit', 0] });
    expect(res.spec.plan).toEqual({ from: 'account', path: 'plan.name' });
    expect(res.spec.renewsAt).toEqual({ from: 'account', path: 'plan.renews_at' });
  });

  it('reports malformed JSON and non-object specs clearly', () => {
    const badJson = parseCustomSpecJson('{ "auth": ');
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error).toMatch(/not valid JSON/i);

    for (const value of ['[]', '"text"', 'null', '42']) {
      const res = parseCustomSpecJson(value);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/JSON object/i);
    }
  });

  it('enforces request and meter limits and allowed HTTP methods', () => {
    const sixRequests = Array.from({ length: 6 }, (_, i) => ({
      name: `r${i}`,
      url: `https://api.example.com/${i}`,
    }));
    const tooManyRequests = parse(baseSpec({ requests: sixRequests }));
    expect(tooManyRequests.ok).toBe(false);

    const thirteenMeters = Array.from({ length: 13 }, (_, i) => ({
      id: `m${i}`,
      label: `M${i}`,
      kind: 'percent',
      from: 'usage',
      percent: 'data.percent',
    }));
    const tooManyMeters = parse(baseSpec({ meters: thirteenMeters }));
    expect(tooManyMeters.ok).toBe(false);

    expect(parse(baseSpec({ requests: [] })).ok).toBe(false);
    expect(parse(baseSpec({ meters: [] })).ok).toBe(false);

    const badMethod = parse(
      baseSpec({ requests: [{ name: 'usage', url: 'https://api.example.com', method: 'PUT' }] }),
    );
    expect(badMethod.ok).toBe(false);
  });

  it('rejects cookie auth and malformed auth headers', () => {
    const cookie = parse(baseSpec({ auth: { type: 'cookie', names: ['sid'] } }));
    expect(cookie.ok).toBe(false);
    if (!cookie.ok) expect(cookie.error).toMatch(/cookie/i);

    const missingHeader = parse(baseSpec({ auth: { type: 'header' } }));
    expect(missingHeader.ok).toBe(false);

    const extraAuthKey = parse(baseSpec({ auth: { type: 'bearer', name: 'X-Key' } }));
    expect(extraAuthKey.ok).toBe(false);
  });

  it('validates expressions, whitelists operators and limits nesting depth', () => {
    const ok = parse(
      baseSpec({
        meters: [
          {
            id: 'usage',
            label: 'Usage',
            kind: 'amount',
            from: 'usage',
            used: nestedExpr(MAX_EXPR_DEPTH),
            limit: 100,
            unit: 'units',
          },
        ],
      }),
    );
    expect(ok.ok).toBe(true);

    const tooDeep = parse(
      baseSpec({
        meters: [
          {
            id: 'usage',
            label: 'Usage',
            kind: 'amount',
            from: 'usage',
            used: nestedExpr(MAX_EXPR_DEPTH + 1),
            unit: 'units',
          },
        ],
      }),
    );
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) expect(tooDeep.error).toMatch(/nested at most/i);

    for (const expr of [
      { pow: [2, 3] },
      { add: ['a'] },
      { add: ['a', 'b'], sub: ['c', 'd'] },
      { coalesce: 'not-an-array' },
      { add: ['a', true] },
      ['a', 'b'],
    ]) {
      expect(
        parse(
          baseSpec({
            meters: [
              { id: 'usage', label: 'Usage', kind: 'percent', from: 'usage', percent: expr },
            ],
          }),
        ).ok,
      ).toBe(false);
    }

    // JSON can carry 1e999, which parses to Infinity
    const nonFinite = parseCustomSpecJson(
      '{"auth":{"type":"bearer"},"requests":[{"name":"r","url":"https://api.example.com"}],' +
        '"meters":[{"id":"m","label":"M","kind":"percent","from":"r","percent":1e999}]}',
    );
    expect(nonFinite.ok).toBe(false);
  });

  it('requires the expression matching each meter kind', () => {
    for (const meter of [
      { id: 'm', label: 'M', kind: 'percent', from: 'usage' },
      { id: 'm', label: 'M', kind: 'amount', from: 'usage' },
      { id: 'm', label: 'M', kind: 'balance', from: 'usage' },
    ]) {
      expect(parse(baseSpec({ meters: [meter] })).ok).toBe(false);
    }
  });

  it('rejects unknown fields and dangling request references', () => {
    expect(parse(baseSpec({ extra: true })).ok).toBe(false);
    expect(
      parse(
        baseSpec({
          meters: [{ id: 'm', label: 'M', kind: 'percent', from: 'missing', percent: 'data.pct' }],
        }),
      ).ok,
    ).toBe(false);
    expect(parse(baseSpec({ plan: { from: 'missing', path: 'plan' } })).ok).toBe(false);
  });
});

describe('custom spec URL safety', () => {
  it('rejects plain http:// for public hosts', () => {
    for (const url of [
      'http://api.example.com/v1/usage',
      'http://8.8.8.8/usage',
      'http://172.32.0.1/usage',
      'http://192.169.1.1/usage',
    ]) {
      const res = requestWithUrl(url);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/https/i);
    }
  });

  it('allows http:// on localhost and private network hosts', () => {
    for (const url of [
      'http://localhost:3000/usage',
      'http://127.0.0.1:8080/usage',
      'http://192.168.1.10/usage',
      'http://10.0.0.2/usage',
      'http://nas.local/usage',
      'http://[::1]:3000/usage',
    ]) {
      expect(requestWithUrl(url).ok).toBe(true);
    }
  });

  it('rejects non-http(s) schemes and unparseable URLs', () => {
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://api.example.com/usage',
      'data:text/plain,hello',
      'not a url',
      'api.example.com/v1/usage',
    ]) {
      expect(requestWithUrl(url).ok).toBe(false);
    }
  });

  it('handles variant placeholders by parsing a substituted URL and checking concrete hosts', () => {
    const httpsVariant = requestWithUrl('https://{host}/v1/usage', {
      variants: { intl: { host: 'api.example.com' } },
      defaultVariant: 'intl',
    });
    expect(httpsVariant.ok).toBe(true);

    const privateHttpVariant = requestWithUrl('http://{host}:3000/v1/usage', {
      variants: { lan: { host: '192.168.1.10' } },
    });
    expect(privateHttpVariant.ok).toBe(true);

    const publicHttpVariant = requestWithUrl('http://{host}/v1/usage', {
      variants: { public: { host: 'api.example.com' } },
    });
    expect(publicHttpVariant.ok).toBe(false);

    const unresolvedHttpVariant = requestWithUrl('http://{host}/v1/usage');
    expect(unresolvedHttpVariant.ok).toBe(false);
  });
});

describe('custom spec storage', () => {
  it('round-trips specs per account through SQLite settings', async () => {
    const repos = await setupRepos();
    expect(await getCustomSpecs(repos)).toEqual({});
    expect(await getCustomSpec(repos, 'a')).toBeUndefined();

    const parsed = parseCustomSpecJson(CUSTOM_SPEC_TEMPLATES[0].json);
    if (!parsed.ok) throw new Error(parsed.error);
    const spec = parsed.spec;
    const other: HttpProviderSpec = { ...spec, auth: { type: 'bearer' } };

    await setCustomSpec(repos, 'a', spec);
    expect(await getCustomSpec(repos, 'a')).toEqual(spec);
    await setCustomSpec(repos, 'b', other);
    expect(Object.keys(await getCustomSpecs(repos)).sort()).toEqual(['a', 'b']);
    expect(JSON.parse((await repos.settings.get('custom-specs')) ?? '{}')).toHaveProperty('a');

    await deleteCustomSpec(repos, 'b');
    expect(await getCustomSpec(repos, 'b')).toBeUndefined();
    await deleteCustomSpec(repos, 'missing');
    expect(await getCustomSpecs(repos)).toEqual({ a: spec });

    await clearCustomSpecs(repos);
    expect(await getCustomSpecs(repos)).toEqual({});
  });
});

describe('customSpecPlugin', () => {
  it('returns unsupported when no custom spec is attached to the context', async () => {
    const plugin = customSpecPlugin();
    expect(plugin.id).toBe(CUSTOM_SPEC_ID);
    const snapshot = await plugin.fetchUsage(
      'acc-1',
      { type: 'apiKey', key: 'sk-test' },
      ctxWith(fakeFetch({}).fetch),
    );
    expect(snapshot).toEqual({
      providerId: CUSTOM_SPEC_ID,
      accountId: 'acc-1',
      fetchedAt: NOW.toISOString(),
      meters: [],
      status: { type: 'unsupported' },
    });
  });

  it('runs the attached spec and always reports the custom-spec provider id', async () => {
    const parsed = parseCustomSpecJson(
      JSON.stringify({
        name: 'My Service',
        auth: { type: 'header', name: 'X-API-Key', prefix: 'Key ' },
        requests: [{ name: 'usage', url: 'https://api.example.com/v1/usage' }],
        meters: [
          {
            id: 'usage',
            label: 'Usage',
            kind: 'percent',
            from: 'usage',
            percent: 'data.percent',
            resetsAt: 'data.reset',
          },
        ],
        plan: { from: 'usage', path: 'plan' },
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const f = fakeFetch({
      'https://api.example.com/v1/usage': {
        json: { data: { percent: 42, reset: '2026-10-07T00:00:00.000Z' }, plan: 'Pro' },
      },
    });
    const snapshot = await customSpecPlugin().fetchUsage(
      'acc-1',
      { type: 'apiKey', key: 'sk-secret' },
      { ...ctxWith(f.fetch), customSpec: { ...parsed.spec, id: 'stale-id' } },
    );
    expect(f.calls[0].headers['X-API-Key']).toBe('Key sk-secret');
    expect(snapshot.providerId).toBe(CUSTOM_SPEC_ID);
    expect(snapshot.accountId).toBe('acc-1');
    expect(snapshot.plan).toBe('Pro');
    expect(snapshot.status).toEqual({ type: 'ok' });
    expect(snapshot.meters).toEqual([
      {
        id: 'usage',
        label: 'Usage',
        kind: { type: 'percent', used: 42 },
        scope: { type: 'overall' },
        resetsAt: '2026-10-07T00:00:00.000Z',
      },
    ]);
  });
});
