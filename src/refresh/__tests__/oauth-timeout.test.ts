import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import type { Credential, UsageSnapshot } from '@/core/types';
import type { AccountView } from '@/data/summary';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import {
  resetCoordinatorForTests,
  runRefreshCycle,
  type CycleDeps,
} from '@/refresh/coordinator';
import { fakeFetch, NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

const TOKEN = 'https://auth.openai.com/oauth/token';
const CODEX_USAGE = 'https://chatgpt.com/backend-api/wham/usage';
const POE = 'https://api.poe.com/usage/current_balance';
const DEADLINE_MS = 10_000;
const BUDGET_MS = 1_000;
const PREVIOUS_SUCCESS = NOW.getTime() - 60_000;

async function setup(stall: 'fetch' | 'body') {
  const db = memoryDriver();
  await migrate(db);
  // Match Expo's serialized transactions without mocking snapshot persistence. The basic
  // in-memory driver otherwise rejects the four simultaneous successful retries as nested.
  const transaction = db.transaction;
  let transactions: Promise<unknown> = Promise.resolve();
  db.transaction = (work) => {
    const next = transactions.then(() => transaction(work));
    transactions = next.catch(() => undefined);
    return next;
  };
  const repos = createRepos(db);
  const store = new CredentialStore(memoryKv());
  const codex = new Map<string, { credential: Credential; snapshot: UsageSnapshot }>();
  for (let i = 0; i < 4; i++) {
    const id = `codex-${i}`;
    const credential: Credential = {
      type: 'oauth',
      accessToken: `private-old-access-${i}`,
      refreshToken: `private-refresh-${i}`,
      expiresAt: NOW.getTime() - 1,
    };
    const snapshot: UsageSnapshot = {
      providerId: 'codex',
      accountId: id,
      fetchedAt: new Date(PREVIOUS_SUCCESS).toISOString(),
      meters: [
        {
          id: 'session',
          label: 'Session window',
          scope: { type: 'overall' },
          kind: { type: 'percent', used: 40 },
        },
      ],
      status: { type: 'ok' },
    };
    await repos.accounts.create({
      id,
      providerId: 'codex',
      label: id,
      authMethod: 'oauthPkce',
      sortOrder: i,
      createdAt: PREVIOUS_SUCCESS,
    });
    await store.save(id, credential);
    await repos.snapshots.save(snapshot);
    await repos.health.recordSuccess(id, PREVIOUS_SUCCESS);
    codex.set(id, { credential, snapshot });
  }
  await repos.accounts.create({
    id: 'poe',
    providerId: 'poe',
    label: 'Fifth account',
    authMethod: 'apiKey',
    sortOrder: 4,
    createdAt: PREVIOUS_SUCCESS,
  });
  await store.save('poe', { type: 'apiKey', key: 'private-poe-key' });
  await repos.settings.setJson('alerts', { enabled: false });

  // Intentionally ignore abort: the deadline must settle the real refresh even when a
  // transport or its response reader does not cooperate. Only finally uses these releases.
  const cleanup: (() => void)[] = [];
  const held = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    cleanup.push(() => reject(new TypeError('test transport disposed')));
    return { promise, resolve };
  };
  const readBody = jest.fn(() => held<string>().promise);
  const healthy = fakeFetch({
    [TOKEN]: {
      json: { access_token: 'new-access', refresh_token: 'rotated-refresh', expires_in: 3600 },
    },
    [CODEX_USAGE]: {
      json: { rate_limit: { primary_window: { used_percent: 25 } } },
    },
  });
  let recovered = false;
  const network = jest.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === POE) {
      return Promise.resolve(
        new Response(JSON.stringify({ current_point_balance: recovered ? 250 : 500 })),
      );
    }
    if (url !== TOKEN || recovered) return healthy.fetch(input, init);
    const request = held<Response>();
    if (stall === 'body') {
      const response = new Response('{}');
      response.text = readBody;
      // Headers arrive after the caller's budget. Body reading must share the original
      // ten-second deadline, not start another ten seconds when headers become available.
      const timer = setTimeout(() => request.resolve(response), 2_000);
      cleanup.push(() => clearTimeout(timer));
    }
    return request.promise;
  });
  const published: AccountView[][] = [];
  const deps: CycleDeps = {
    repos,
    creds: new CredentialManager(store),
    fetch: network as typeof fetch,
    now: () => new Date(),
    notifier: {
      permission: async () => 'granted',
      send: async () => {},
      scheduled: async () => [],
      cancel: async () => {},
    },
    publish: async (views) => {
      published.push(views);
    },
  };
  return {
    deps,
    repos,
    store,
    codex,
    published,
    readBody,
    callsFor: (url: string) => network.mock.calls.filter(([input]) => String(input) === url),
    recover: () => {
      recovered = true;
    },
    dispose: async () => {
      for (const release of cleanup) release();
      // Also drain real work on a failing assertion, so credential/account locks and the
      // coordinator are released before the next case. No release drives the assertions.
      await jest.runAllTimersAsync();
    },
  };
}

describe('bounded refresh queue with stalled Codex OAuth', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    resetCoordinatorForTests();
  });

  afterEach(() => {
    resetCoordinatorForTests();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each(['fetch', 'body'] as const)(
    'times out a stalled %s, drains the fifth account, and unlocks the next cycle after its budget expires',
    async (stall) => {
      const s = await setup(stall);
      try {
        const first = runRefreshCycle(s.deps, { force: true, budgetMs: BUDGET_MS });
        // Async timer advancement drains the repository/credential promise chains too;
        // no guessed number of Promise.resolve() flushes is needed.
        await jest.advanceTimersByTimeAsync(0);
        expect(s.callsFor(TOKEN)).toHaveLength(4);
        expect(s.callsFor(POE)).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(BUDGET_MS);
        expect(await first).toEqual({
          outcomes: {},
          alertsSent: 0,
          pruned: false,
          timedOut: true,
        });
        // The budget bounds the caller, not real work: do not overlap another cycle yet.
        expect(runRefreshCycle(s.deps, { force: true })).toBe(first);
        expect(s.callsFor(TOKEN)).toHaveLength(4);

        await jest.advanceTimersByTimeAsync(DEADLINE_MS - BUDGET_MS - 1);
        expect(s.readBody).toHaveBeenCalledTimes(stall === 'body' ? 4 : 0);
        expect(s.callsFor(POE)).toHaveLength(0);
        expect(s.published).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(1);
        // Nothing manually released the hanging network. OAuth timeouts must free the
        // four workers so the fifth account can really fetch and persist its balance.
        expect(s.callsFor(POE)).toHaveLength(1);
        expect(s.callsFor(CODEX_USAGE)).toHaveLength(0);
        for (const [, init] of s.callsFor(TOKEN)) expect(init?.signal?.aborted).toBe(true);
        for (const [id, previous] of s.codex) {
          expect(await s.repos.health.get(id)).toMatchObject({
            statusType: 'stale',
            errorKind: 'network',
            errorMessage: 'The request timed out.',
            failures: 1,
            lastAttemptAt: NOW.getTime(),
            lastSuccessAt: PREVIOUS_SUCCESS,
          });
          expect(await s.store.load(id)).toEqual(previous.credential);
          expect(await s.repos.snapshots.latest(id, 'codex')).toEqual(previous.snapshot);
        }
        expect(await s.repos.snapshots.latest('poe', 'poe')).toMatchObject({
          fetchedAt: new Date(NOW.getTime() + DEADLINE_MS).toISOString(),
          meters: [{ kind: { type: 'balance', value: 500 } }],
          status: { type: 'ok' },
        });
        expect(await s.repos.health.get('poe')).toMatchObject({ statusType: 'ok', failures: 0 });
        expect(s.published).toHaveLength(1);
        expect(await s.repos.settings.get('lastPruneAt')).toBe(
          String(NOW.getTime() + DEADLINE_MS),
        );

        s.recover();
        const second = runRefreshCycle(s.deps, { force: true });
        expect(second).not.toBe(first);
        await jest.advanceTimersByTimeAsync(0);
        const result = await second;
        expect(result.timedOut).toBe(false);
        expect(Object.keys(result.outcomes)).toHaveLength(5);
        expect(Object.values(result.outcomes).every((outcome) => outcome.type === 'ok')).toBe(true);
        expect(s.callsFor(TOKEN)).toHaveLength(8);
        expect(s.callsFor(CODEX_USAGE)).toHaveLength(4);
        expect(s.callsFor(POE)).toHaveLength(2);
        for (const id of s.codex.keys()) {
          expect(await s.store.load(id)).toMatchObject({
            accessToken: 'new-access',
            refreshToken: 'rotated-refresh',
          });
          expect(await s.repos.health.get(id)).toMatchObject({ statusType: 'ok', failures: 0 });
          expect(await s.repos.snapshots.latest(id, 'codex')).toMatchObject({
            meters: [{ kind: { type: 'percent', used: 25 } }],
          });
        }
        expect(await s.repos.snapshots.latest('poe', 'poe')).toMatchObject({
          meters: [{ kind: { type: 'balance', value: 250 } }],
        });
        expect(s.published).toHaveLength(2);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        await s.dispose();
      }
    },
  );
});
