import { z } from 'zod';

import type { Expr } from '@/core/expr';
import {
  runSpec,
  type HttpProviderSpec,
  type MeterSpec,
  type RequestSpec,
} from '@/core/spec-engine';
import type { FetchContext, ProviderPlugin, UsageSnapshot } from '@/core/types';
import type { Repos } from '@/db/repos';
import { isPrivateHost } from '@/providers/relay/inspect';

/**
 * User-authored declarative HTTP specs. Everything is validated into the same read-only
 * `HttpProviderSpec` the built-in providers use: no code execution, no cookie auth, and plain
 * http:// only on this device or a private network. Credentials still only travel through the
 * normal Authorization/header code in the spec engine.
 */

export const CUSTOM_SPEC_ID = 'custom-spec';
export const CUSTOM_SPECS_KEY = 'custom-specs';
export const MAX_EXPR_DEPTH = 6;
const MAX_REQUESTS = 5;
const MAX_METERS = 12;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Validates an expression AST without evaluating it. Returns a user-facing problem string, or
 * undefined when the value is a finite number, a path string, or one of the whitelisted operators
 * nested at most `MAX_EXPR_DEPTH` levels deep.
 */
export function exprProblem(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return undefined;
  if (typeof value === 'number')
    return Number.isFinite(value) ? undefined : 'Numbers must be finite.';
  if (!isPlainObject(value))
    return 'Use a field path, a finite number, or an expression like { "add": [a, b] }.';
  const keys = Object.keys(value);
  if (keys.length !== 1)
    return 'An expression object must have exactly one key: add, sub, mul, div, or coalesce.';
  const [op] = keys;
  if (op === 'coalesce') {
    if (depth >= MAX_EXPR_DEPTH)
      return `Expressions can be nested at most ${MAX_EXPR_DEPTH} levels deep.`;
    const list = value.coalesce;
    if (!Array.isArray(list)) return 'The "coalesce" expression must be an array.';
    for (const item of list) {
      const problem = exprProblem(item, depth + 1);
      if (problem) return problem;
    }
    return undefined;
  }
  if (op === 'add' || op === 'sub' || op === 'mul' || op === 'div') {
    if (depth >= MAX_EXPR_DEPTH)
      return `Expressions can be nested at most ${MAX_EXPR_DEPTH} levels deep.`;
    const pair = value[op];
    if (!Array.isArray(pair) || pair.length !== 2)
      return `The "${op}" expression must be an array of two expressions.`;
    for (const item of pair) {
      const problem = exprProblem(item, depth + 1);
      if (problem) return problem;
    }
    return undefined;
  }
  return `Unsupported expression operator "${op}". Use add, sub, mul, div, or coalesce.`;
}

const exprSchema: z.ZodType<Expr> = z
  .unknown()
  .superRefine((value, ctx) => {
    const problem = exprProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  })
  .transform((value) => value as Expr);

const authSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('bearer'),
      accountHeader: z.string().trim().min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('header'),
      name: z.string().trim().min(1, 'Header name is required.'),
      prefix: z.string().optional(),
    })
    .strict(),
]);

const requestSchema = z
  .object({
    name: z.string().trim().min(1, 'Request name is required.'),
    url: z.string().trim().min(1, 'URL is required.'),
    method: z.enum(['GET', 'POST']).optional(),
    body: z.unknown().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    optional: z.boolean().optional(),
  })
  .strict();

const eachSchema = z
  .object({
    path: z.string().trim().min(1, 'Path is required.'),
    where: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const idBySchema = z
  .object({
    field: z.string().trim().min(1, 'Field is required.'),
    map: z.record(z.string(), z.string()),
    labels: z.record(z.string(), z.string()).optional(),
    fallbackId: z.string().optional(),
  })
  .strict();

const meterSchema = z
  .object({
    id: z.string().trim().min(1, 'Meter id is required.'),
    label: z.string().trim().min(1, 'Meter label is required.'),
    kind: z.enum(['percent', 'amount', 'balance']),
    from: z.string().trim().min(1, 'Request name is required.'),
    each: eachSchema.optional(),
    idBy: idBySchema.optional(),
    requires: z.array(exprSchema).optional(),
    percent: exprSchema.optional(),
    used: exprSchema.optional(),
    limit: exprSchema.optional(),
    value: exprSchema.optional(),
    unit: z.string().optional(),
    resetsAt: exprSchema.optional(),
    resetsInSeconds: exprSchema.optional(),
    model: z.string().optional(),
    modelFrom: z.string().optional(),
  })
  .strict();

const refSchema = z
  .object({
    from: z.string().trim().min(1, 'Request name is required.'),
    path: exprSchema,
  })
  .strict();

const specShapeSchema = z
  .object({
    name: z.string().optional(),
    // accepted so pasted specs keep working, but the saved spec always uses custom-spec
    id: z.string().optional(),
    auth: authSchema,
    requests: z
      .array(requestSchema)
      .min(1, 'Add at least one request.')
      .max(MAX_REQUESTS, `Use at most ${MAX_REQUESTS} requests.`),
    meters: z
      .array(meterSchema)
      .min(1, 'Add at least one meter.')
      .max(MAX_METERS, `Use at most ${MAX_METERS} meters.`),
    plan: refSchema.optional(),
    renewsAt: refSchema.optional(),
    variants: z.record(z.string(), z.record(z.string(), z.string())).optional(),
    defaultVariant: z.string().optional(),
    forbiddenIsAuth: z.boolean().optional(),
  })
  .strict();

type SpecShape = z.infer<typeof specShapeSchema>;

/** Replace `{var}` placeholders; unknown placeholders stay intact, as in the engine. */
function fillVars(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

/**
 * URL safety check: https:// anywhere, plain http:// only for localhost / private LAN hosts.
 * Placeholders are replaced with a dummy token so the URL can be parsed; for an http:// template
 * with variant hosts, every concrete variant must also be a private host.
 */
function requestUrlProblem(
  url: string,
  variants?: Record<string, Record<string, string>>,
): string | undefined {
  const trimmed = url.trim();
  const hasPlaceholder = /\{\w+\}/.test(trimmed);
  const substituted = trimmed.replace(/\{(\w+)\}/g, 'placeholder');
  let parsed: URL;
  try {
    parsed = new URL(substituted);
  } catch {
    return 'Enter a valid URL including https://, e.g. https://api.example.com/v1/usage';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'Only http:// and https:// URLs are allowed.';
  }
  if (parsed.protocol === 'https:') return undefined;

  const insecure =
    'Plain http:// is only allowed for local or private network addresses; use https:// for public hosts.';
  const variantList = Object.values(variants ?? {});
  if (hasPlaceholder && variantList.length > 0) {
    for (const vars of variantList) {
      const rendered = fillVars(trimmed, vars);
      let concrete: URL;
      try {
        concrete = new URL(rendered);
      } catch {
        return 'Enter a valid URL including https://, e.g. https://api.example.com/v1/usage';
      }
      if (concrete.protocol === 'https:') continue;
      if (concrete.protocol !== 'http:' || !isPrivateHost(concrete.hostname)) return insecure;
    }
    return undefined;
  }
  return isPrivateHost(parsed.hostname) ? undefined : insecure;
}

function formatIssue(issue: z.ZodIssue): string {
  const path = issue.path.length ? issue.path.map(String).join('.') : '';
  if (issue.code === 'unrecognized_keys') {
    const keys = 'keys' in issue && Array.isArray(issue.keys) ? issue.keys.join(', ') : '';
    return `${path ? `${path}: ` : ''}Unknown field${keys.includes(',') ? 's' : ''}${keys ? `: ${keys}` : ''}.`;
  }
  return path ? `${path}: ${issue.message}` : issue.message;
}

export type ParseCustomSpecResult =
  { ok: true; spec: HttpProviderSpec; defaultName?: string } | { ok: false; error: string };

/** Validate user-provided JSON into a safe HttpProviderSpec at most 6 expression levels deep. */
export function parseCustomSpecJson(rawJson: string): ParseCustomSpecResult {
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      error: 'The spec is not valid JSON. Check the brackets, quotes and commas.',
    };
  }
  if (!isPlainObject(raw)) return { ok: false, error: 'The spec must be a JSON object.' };
  if (isPlainObject(raw.auth) && raw.auth.type === 'cookie') {
    return {
      ok: false,
      error: 'Cookie authentication is not supported in custom specs. Use bearer or header auth.',
    };
  }

  const parsed = specShapeSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: formatIssue(parsed.error.issues[0]) };
  }
  const data: SpecShape = parsed.data;

  for (let i = 0; i < data.requests.length; i++) {
    const problem = requestUrlProblem(data.requests[i].url, data.variants);
    if (problem) return { ok: false, error: `requests.${i}.url: ${problem}` };
  }

  const requestNames = new Set(data.requests.map((r) => r.name));
  if (requestNames.size !== data.requests.length) {
    return { ok: false, error: 'requests: Request names must be unique.' };
  }
  for (let i = 0; i < data.meters.length; i++) {
    const m = data.meters[i];
    if (!requestNames.has(m.from)) {
      return { ok: false, error: `meters.${i}.from: No request named "${m.from}".` };
    }
    if (m.kind === 'percent' && m.percent === undefined) {
      return {
        ok: false,
        error: `meters.${i}.percent: A percent meter needs a percent expression.`,
      };
    }
    if (m.kind === 'amount' && m.used === undefined) {
      return { ok: false, error: `meters.${i}.used: An amount meter needs a used expression.` };
    }
    if (m.kind === 'balance' && m.value === undefined) {
      return { ok: false, error: `meters.${i}.value: A balance meter needs a value expression.` };
    }
  }
  for (const [key, ref] of [
    ['plan', data.plan],
    ['renewsAt', data.renewsAt],
  ] as const) {
    if (ref && !requestNames.has(ref.from)) {
      return { ok: false, error: `${key}.from: No request named "${ref.from}".` };
    }
  }

  const spec: HttpProviderSpec = {
    id: CUSTOM_SPEC_ID,
    auth: data.auth,
    requests: data.requests as RequestSpec[],
    meters: data.meters as MeterSpec[],
    ...(data.plan ? { plan: data.plan } : {}),
    ...(data.renewsAt ? { renewsAt: data.renewsAt } : {}),
    ...(data.variants ? { variants: data.variants } : {}),
    ...(data.defaultVariant ? { defaultVariant: data.defaultVariant } : {}),
    ...(data.forbiddenIsAuth !== undefined ? { forbiddenIsAuth: data.forbiddenIsAuth } : {}),
  };
  const defaultName = data.name?.trim() || undefined;
  return defaultName ? { ok: true, spec, defaultName } : { ok: true, spec };
}

// ---------------------------------------------------------------- starter templates

export interface CustomSpecTemplate {
  id: 'balance' | 'quota' | 'percent';
  title: string;
  description: string;
  json: string;
}

function templateJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Three editable starting points: a balance, a quota with a limit, and a percentage window. */
export const CUSTOM_SPEC_TEMPLATES: CustomSpecTemplate[] = [
  {
    id: 'balance',
    title: 'Balance',
    description: 'Show a remaining balance from a JSON field, such as account credits.',
    json: templateJson({
      name: 'My API',
      auth: { type: 'bearer' },
      requests: [{ name: 'balance', url: 'https://api.example.com/v1/balance' }],
      meters: [
        {
          id: 'balance',
          label: 'Balance',
          kind: 'balance',
          from: 'balance',
          value: 'data.balance',
          unit: 'USD',
        },
      ],
    }),
  },
  {
    id: 'quota',
    title: 'Quota',
    description: 'Show usage against a limit, optionally with a reset time.',
    json: templateJson({
      name: 'My API quota',
      auth: { type: 'bearer' },
      requests: [{ name: 'quota', url: 'https://api.example.com/v1/quota' }],
      meters: [
        {
          id: 'monthly',
          label: 'Monthly quota',
          kind: 'amount',
          from: 'quota',
          used: 'data.used',
          limit: 'data.limit',
          unit: 'requests',
          resetsAt: 'data.resets_at',
        },
      ],
    }),
  },
  {
    id: 'percent',
    title: 'Percent',
    description: 'Show a percentage used, such as a session or weekly window.',
    json: templateJson({
      name: 'My API plan',
      auth: { type: 'header', name: 'X-API-Key' },
      requests: [{ name: 'usage', url: 'https://api.example.com/v1/usage' }],
      meters: [
        {
          id: 'session',
          label: 'Usage',
          kind: 'percent',
          from: 'usage',
          percent: 'data.used_percent',
          resetsAt: 'data.resets_at',
        },
      ],
    }),
  },
];

// ---------------------------------------------------------------- storage (SQLite settings)

export async function getCustomSpecs(repos: Repos): Promise<Record<string, HttpProviderSpec>> {
  const raw = await repos.settings.getJson<unknown>(CUSTOM_SPECS_KEY, {});
  if (!isPlainObject(raw)) return {};
  const out: Record<string, HttpProviderSpec> = {};
  for (const [accountId, value] of Object.entries(raw)) {
    if (isPlainObject(value)) out[accountId] = value as unknown as HttpProviderSpec;
  }
  return out;
}

export async function getCustomSpec(
  repos: Repos,
  accountId: string,
): Promise<HttpProviderSpec | undefined> {
  return (await getCustomSpecs(repos))[accountId];
}

export async function setCustomSpec(
  repos: Repos,
  accountId: string,
  spec: HttpProviderSpec,
): Promise<void> {
  const all = await getCustomSpecs(repos);
  all[accountId] = spec;
  await repos.settings.setJson(CUSTOM_SPECS_KEY, all);
}

export async function deleteCustomSpec(repos: Repos, accountId: string): Promise<void> {
  const all = await getCustomSpecs(repos);
  if (!(accountId in all)) return;
  delete all[accountId];
  await repos.settings.setJson(CUSTOM_SPECS_KEY, all);
}

export async function clearCustomSpecs(repos: Repos): Promise<void> {
  await repos.settings.setJson(CUSTOM_SPECS_KEY, {});
}

// ---------------------------------------------------------------- provider plugin

export function customSpecPlugin(): ProviderPlugin {
  return {
    id: CUSTOM_SPEC_ID,
    async fetchUsage(accountId, cred, ctx: FetchContext) {
      if (!ctx.customSpec) {
        const snapshot: UsageSnapshot = {
          providerId: CUSTOM_SPEC_ID,
          accountId,
          fetchedAt: ctx.now().toISOString(),
          meters: [],
          status: { type: 'unsupported' },
        };
        return snapshot;
      }
      const snapshot = await runSpec(ctx.customSpec, accountId, cred, ctx);
      return { ...snapshot, providerId: CUSTOM_SPEC_ID };
    },
  };
}
