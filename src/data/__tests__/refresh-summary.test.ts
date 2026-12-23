import {
  accountName,
  safeRefreshMessage,
  summarizeCycle,
  summarizeOutcomes,
} from '@/data/refresh-summary';
import type { AccountView } from '@/data/summary';

const view = (id: string, providerId: string, name: string, label = name): AccountView => ({
  account: { id, providerId, label, authMethod: 'apiKey', sortOrder: 0, createdAt: 0 },
  meta: { id: providerId, name, automation: 'spec', auth: ['apiKey'] },
  snapshot: null,
  health: null,
  source: 'auto',
});

const views = [
  view('a', 'deepseek', 'DeepSeek Open Platform'),
  view('b', 'relay', 'API relay', '小猫 API'),
  view('c', 'cline', 'Cline / ClinePass'),
];
const ok = { type: 'ok' as const, snapshot: {} as never };

describe('refresh summary', () => {
  it('counts updated accounts and ignores ones that never refresh', () => {
    expect(
      summarizeOutcomes({ a: ok, c: ok, b: { type: 'skipped', reason: 'legacy-account' } }, views),
    ).toEqual({ kind: 'ok', updated: 2 });
  });

  it('ignores accounts skipped as legacy or paused', () => {
    expect(
      summarizeOutcomes(
        {
          a: ok,
          b: { type: 'skipped', reason: 'paused' },
          c: { type: 'skipped', reason: 'legacy-account' },
        },
        views,
      ),
    ).toEqual({ kind: 'ok', updated: 1 });
  });

  it('names each failed account (relays by their site name) with its reason', () => {
    expect(
      summarizeOutcomes(
        {
          a: ok,
          b: { type: 'failed', kind: 'network', message: 'The request timed out.' },
          c: {
            type: 'failed',
            kind: 'invalid-credential',
            message: 'The credential was rejected.',
          },
        },
        views,
      ),
    ).toEqual({
      kind: 'partial',
      updated: 1,
      failed: [
        { accountId: 'b', name: '小猫 API', kind: 'network', message: 'The request timed out.' },
        {
          accountId: 'c',
          name: 'Cline / ClinePass',
          kind: 'invalid-credential',
          message: 'The credential was rejected.',
        },
      ],
    });
  });

  it('preserves completed updates and failed-account feedback in a finished cycle', () => {
    expect(
      summarizeCycle(
        {
          outcomes: {
            a: ok,
            removed: { type: 'failed', kind: 'server', message: 'The service returned HTTP 500.' },
          },
          alertsSent: 0,
          pruned: false,
          timedOut: false,
        },
        views,
      ),
    ).toEqual({
      kind: 'partial',
      updated: 1,
      failed: [
        {
          accountId: 'removed',
          name: 'removed',
          kind: 'server',
          message: 'The service returned HTTP 500.',
        },
      ],
    });
  });

  it('reports a cycle that ran out of time', () => {
    expect(
      summarizeCycle({ outcomes: {}, alertsSent: 0, pruned: false, timedOut: true }, views),
    ).toEqual({ kind: 'timeout' });
  });

  it('keeps distinct aliases and stable IDs for multiple accounts at the same provider', () => {
    const accounts = [
      view('work', 'codex', 'ChatGPT / Codex', 'Work'),
      view('home', 'codex', 'ChatGPT / Codex', 'Home'),
    ];
    expect(accountName(accounts[0])).toBe('ChatGPT / Codex · Work');
    expect(
      summarizeOutcomes(
        {
          work: { type: 'failed', kind: 'network', message: 'Could not reach the service.' },
          home: { type: 'failed', kind: 'network', message: 'The request timed out.' },
        },
        accounts,
      ),
    ).toMatchObject({
      kind: 'partial',
      updated: 0,
      failed: [
        { accountId: 'work', name: 'ChatGPT / Codex · Work', kind: 'network' },
        { accountId: 'home', name: 'ChatGPT / Codex · Home', kind: 'network' },
      ],
    });
  });

  it('explains a rate-limited skip and retains its Retry-After rather than claiming success', () => {
    const account = {
      ...views[0],
      health: {
        accountId: 'a',
        failures: 1,
        statusType: 'stale',
        errorKind: 'rate-limited',
        retryAfterAt: 123_000,
      },
    };
    expect(
      summarizeOutcomes({ a: { type: 'skipped', reason: 'rate-limited' } }, [account]),
    ).toEqual({
      kind: 'partial',
      updated: 0,
      failed: [
        {
          accountId: 'a',
          name: 'DeepSeek Open Platform',
          kind: 'rate-limited',
          message: 'The service is rate limiting requests. Will retry later.',
          retryAfterAt: 123_000,
          skipped: true,
        },
      ],
    });
  });

  it('uses a new Retry-After from this result even before account queries reload', () => {
    expect(
      summarizeOutcomes(
        {
          a: { type: 'failed', kind: 'rate-limited', message: 'limited', retryAfterAt: 987_000 },
        },
        views,
      ),
    ).toMatchObject({
      kind: 'partial',
      failed: [{ accountId: 'a', retryAfterAt: 987_000 }],
    });
  });

  it('explains local backoff, auth-required and removed-account skips separately', () => {
    expect(
      summarizeOutcomes(
        {
          a: { type: 'skipped', reason: 'rate-limited' },
          b: { type: 'skipped', reason: 'rate-limited' },
          c: { type: 'skipped', reason: 'missing-account' },
        },
        views.map((v) =>
          v.account.id === 'b'
            ? {
                ...v,
                health: { accountId: 'b', failures: 0, statusType: 'authExpired' },
              }
            : v,
        ),
      ),
    ).toMatchObject({
      kind: 'partial',
      updated: 0,
      failed: [
        {
          accountId: 'a',
          kind: 'rate-limited',
          skipped: true,
          message: 'Refresh was skipped. Please wait before retrying.',
        },
        {
          accountId: 'b',
          kind: 'invalid-credential',
          skipped: true,
          message: 'The credential was rejected. Re-enter or re-authorize this account.',
        },
        {
          accountId: 'c',
          kind: 'missing-account',
          skipped: true,
          message: 'This account no longer exists.',
        },
      ],
    });
  });

  it('does not report an empty or entirely paused/read-only refresh as updated zero accounts', () => {
    expect(summarizeOutcomes({}, [])).toEqual({ kind: 'idle' });
    expect(
      summarizeOutcomes(
        {
          a: { type: 'skipped', reason: 'paused' },
          b: { type: 'skipped', reason: 'legacy-account' },
          c: { type: 'manual' },
        },
        views,
      ),
    ).toEqual({ kind: 'idle' });
  });

  it('only exposes safe classified messages, never an arbitrary provider or storage error', () => {
    const secret = 'Authorization: Bearer secret-key';
    expect(safeRefreshMessage('server', secret)).toBe(
      'The service returned an error. Please try again later.',
    );
    expect(safeRefreshMessage('network', secret)).toBe('Could not reach the service.');
    expect(safeRefreshMessage(undefined, secret)).toBe(
      'Refresh could not finish. Please try again.',
    );
    expect(safeRefreshMessage('network', 'The request timed out.')).toBe('The request timed out.');
  });
});
