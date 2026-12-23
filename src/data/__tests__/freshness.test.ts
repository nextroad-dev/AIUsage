import { accountFreshness, FRESHNESS_MAX_AGE_MS, freshnessSummary } from '@/data/freshness';
import type { AccountView } from '@/data/summary';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const HOUR = 3_600_000;

function view(id = 'a', age = 0, overrides: Partial<AccountView> = {}): AccountView {
  return {
    account: {
      id,
      providerId: 'codex',
      label: id,
      authMethod: 'apiKey',
      sortOrder: 0,
      createdAt: 1,
    },
    source: 'auto',
    snapshot: {
      accountId: id,
      providerId: 'codex',
      fetchedAt: new Date(NOW - age).toISOString(),
      meters: [
        {
          id: 'session',
          label: '5-hour window',
          kind: { type: 'percent', used: 42 },
          scope: { type: 'overall' },
        },
      ],
      status: { type: 'ok' },
    },
    health: null,
    ...overrides,
  };
}

describe('accountFreshness', () => {
  it('uses the actual snapshot time rather than the health success/attempt time', () => {
    const v = view('a', 7 * HOUR, {
      health: {
        accountId: 'a',
        failures: 0,
        statusType: 'ok',
        lastSuccessAt: NOW,
        lastAttemptAt: NOW,
      },
    });
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'stale', observedAt: NOW - 7 * HOUR });
    expect(v.snapshot!.meters[0].kind).toEqual({ type: 'percent', used: 42 });
  });

  it('keeps the six-hour boundary fresh and marks older readings stale', () => {
    expect(accountFreshness(view('a', FRESHNESS_MAX_AGE_MS), NOW).kind).toBe('fresh');
    expect(accountFreshness(view('a', FRESHNESS_MAX_AGE_MS + 1), NOW).kind).toBe('stale');
  });

  it('allows the UI clock tick to lag a new fetch slightly, but rejects implausible future readings', () => {
    expect(accountFreshness(view('a', -30_000), NOW)).toEqual({
      kind: 'fresh',
      observedAt: NOW + 30_000,
    });
    expect(accountFreshness(view('a', -60_001), NOW)).toEqual({ kind: 'missing' });
  });

  it.each(['authExpired', 'error', 'unsupported'])(
    'marks a recent reading as failed after %s',
    (statusType) => {
      expect(
        accountFreshness(
          view('a', HOUR, { health: { accountId: 'a', failures: 1, statusType } }),
          NOW,
        ),
      ).toEqual({ kind: 'failed', observedAt: NOW - HOUR });
    },
  );

  it('honours explicit stale states even when the reading is recent', () => {
    expect(
      accountFreshness(
        view('a', 0, { health: { accountId: 'a', failures: 1, statusType: 'stale' } }),
        NOW,
      ),
    ).toEqual({ kind: 'stale', observedAt: NOW });
    const v = view();
    v.snapshot!.status = { type: 'stale' };
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'stale', observedAt: NOW });
  });

  it('distinguishes first-load missing data from a failed first request', () => {
    expect(accountFreshness(view('a', 0, { snapshot: null }), NOW)).toEqual({ kind: 'missing' });
    expect(
      accountFreshness(
        view('a', 0, {
          snapshot: null,
          health: { accountId: 'a', failures: 1, statusType: 'error', lastAttemptAt: NOW },
        }),
        NOW,
      ),
    ).toEqual({ kind: 'failed' });
    expect(
      accountFreshness(
        view('a', 0, {
          snapshot: null,
          health: {
            accountId: 'a',
            failures: 1,
            statusType: 'stale',
            errorKind: 'network',
            lastAttemptAt: NOW,
          },
        }),
        NOW,
      ),
    ).toEqual({ kind: 'failed' });
  });

  it.each(['not-a-date', '', '2027-01-01T00:00:00Z'])(
    'does not invent an observation for timestamp %j',
    (fetchedAt) => {
      const v = view();
      v.snapshot!.fetchedAt = fetchedAt;
      expect(accountFreshness(v, NOW)).toEqual({ kind: 'missing' });
      expect(freshnessSummary([v], NOW)).toEqual({ total: 1, current: 0, needsAttention: 1 });
    },
  );

  it('requires a finite meter value, accepts zero/negative balances, and handles an invalid clock', () => {
    const v = view();
    v.snapshot!.meters = [];
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'missing' });
    v.snapshot!.meters = [
      {
        id: 'credits',
        label: 'Credits',
        scope: { type: 'overall' },
        kind: { type: 'balance', value: NaN, unit: 'USD' },
      },
    ];
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'missing' });
    v.snapshot!.meters[0].kind = { type: 'amount', used: Infinity, unit: 'USD' };
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'missing' });
    v.snapshot!.meters[0].kind = { type: 'balance', value: 0, unit: 'USD' };
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'fresh', observedAt: NOW });
    v.snapshot!.meters[0].kind = { type: 'balance', value: -2, unit: 'USD' };
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'fresh', observedAt: NOW });
    expect(accountFreshness(v, NaN)).toEqual({ kind: 'missing' });
  });

  it('does not advance or zero an elapsed quota window', () => {
    const v = view('a', HOUR);
    v.snapshot!.meters[0].resetsAt = new Date(NOW - 1).toISOString();
    const before = JSON.stringify(v);
    expect(accountFreshness(v, NOW)).toEqual({ kind: 'fresh', observedAt: NOW - HOUR });
    expect(JSON.stringify(v)).toBe(before);
  });
});

describe('freshnessSummary', () => {
  it('reports mixed current/stale/failed/missing accounts without allowing one success to mask the rest', () => {
    const views = [
      view('fresh'),
      view('old', 7 * HOUR),
      view('failed', HOUR, { health: { accountId: 'failed', failures: 1, statusType: 'error' } }),
      view('new', 0, { snapshot: null }),
    ];
    expect(freshnessSummary(views, NOW)).toEqual({
      total: 4,
      current: 1,
      needsAttention: 3,
      lastSuccessAt: NOW,
    });
  });

  it('reports all failed accounts, retaining only real observed times', () => {
    const failed = { accountId: 'a', failures: 1, statusType: 'authExpired', lastSuccessAt: NOW };
    expect(
      freshnessSummary(
        [
          view('a', 2 * HOUR, { health: failed }),
          view('b', 0, { snapshot: null, health: { ...failed, accountId: 'b' } }),
        ],
        NOW,
      ),
    ).toEqual({ total: 2, current: 0, needsAttention: 2, lastSuccessAt: NOW - 2 * HOUR });
  });

  it('excludes paused and historical accounts from counts and the latest success', () => {
    const paused = view('paused', 0, { paused: true });
    const legacy = view('legacy', 0, { source: 'legacy' });
    const manual = view('manual');
    manual.account.authMethod = 'manual';
    const session = view('session');
    session.account.authMethod = 'webviewSession';
    expect(accountFreshness(paused, NOW).kind).toBe('paused');
    expect(accountFreshness(legacy, NOW).kind).toBe('readonly');
    expect(freshnessSummary([paused, legacy, manual, session, view('active', HOUR)], NOW)).toEqual({
      total: 1,
      current: 1,
      needsAttention: 0,
      lastSuccessAt: NOW - HOUR,
    });
    expect(freshnessSummary([paused, legacy], NOW)).toEqual({
      total: 0,
      current: 0,
      needsAttention: 0,
    });
    expect(freshnessSummary([], NOW)).toEqual({ total: 0, current: 0, needsAttention: 0 });
  });
});
