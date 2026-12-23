import {
  CUSTOM_SPEC_TEMPLATES,
  MAX_EXPR_DEPTH,
  exprProblem,
  getCustomSpecs,
  parseCustomSpecJson,
} from '@/providers/custom-spec';

const spec = (extra: Record<string, unknown> = {}) => ({
  ...JSON.parse(CUSTOM_SPEC_TEMPLATES[0].json),
  ...extra,
});

describe('custom spec validation boundaries', () => {
  it('reports deeply nested or invalid coalesce expressions', () => {
    expect(exprProblem({ coalesce: [false] })).toMatch(/field path/);
    expect(exprProblem({ coalesce: [1] }, MAX_EXPR_DEPTH)).toMatch(/nested at most/);
  });

  it('reports duplicate request names and retains forbidden-auth behavior', () => {
    const requests = [
      { name: 'balance', url: 'https://a.test' },
      { name: 'balance', url: 'https://b.test' },
    ];
    expect(parseCustomSpecJson(JSON.stringify(spec({ requests })))).toMatchObject({
      ok: false,
      error: 'requests: Request names must be unique.',
    });
    expect(parseCustomSpecJson(JSON.stringify(spec({ forbiddenIsAuth: true })))).toMatchObject({
      ok: true,
      spec: { forbiddenIsAuth: true },
    });
  });

  it('reports plural unknown fields and nested unknown fields', () => {
    expect(
      parseCustomSpecJson(JSON.stringify(spec({ unsupported: true, extra: 1 }))),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('Unknown fields: unsupported, extra'),
    });
    expect(
      parseCustomSpecJson(JSON.stringify(spec({ auth: { type: 'bearer', unknown: 1 } }))),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('auth: Unknown field: unknown'),
    });
  });

  it('leaves unknown variant names unresolved and rejects invalid rendered hostnames', () => {
    const parse = (url: string, variants: unknown) =>
      parseCustomSpecJson(JSON.stringify(spec({ requests: [{ name: 'balance', url }], variants })));
    expect(parse('http://{host}/balance', { missing: {} })).toMatchObject({
      ok: false,
    });
    expect(parse('http://{host}/balance', { invalid: { host: '[' } })).toMatchObject({
      ok: false,
      error: expect.stringContaining('Enter a valid URL'),
    });
  });

  it('ignores a corrupt custom spec map', async () => {
    await expect(
      getCustomSpecs({ settings: { getJson: async () => [] } } as never),
    ).resolves.toEqual({});
  });
});
