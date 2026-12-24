import type { Notifier } from '@/alerts/dispatch';
import type { AlertEvent } from '@/alerts/evaluate';
import { CredentialManager } from '@/authkit/refresh';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import {
  resetCoordinatorForTests,
  runAccountRefreshCycle,
  runRefreshCycle,
  subscribeLateRefreshCompletion,
  type CycleDeps,
  type LateRefreshCompletion,
} from '@/refresh/coordinator';
import type { AccountView } from '@/data/summary';
import { fakeFetch, NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';
import { CodexResetService, SOURCE } from '@/data/codex-reset/service';

const POE = 'https://api.poe.com/usage/current_balance';
const OR_KEY = 'https://openrouter.ai/api/v1/key';
const OR_CREDITS = 'https://openrouter.ai/api/v1/credits';

async function setup(routes: Parameters<typeof fakeFetch>[0], clock = { t: NOW.getTime() }) {
  resetCoordinatorForTests();
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const store = new CredentialStore(memoryKv());
  const f = fakeFetch(routes);
  const sent: AlertEvent[] = [];
  const notifier: Notifier = {
    permission: async () => 'granted',
    send: async (e) => void sent.push(e),
    scheduled: async () => [],
    cancel: async () => undefined,
  };
  const deps: CycleDeps = {
    repos,
    creds: new CredentialManager(store),
    fetch: f.fetch,
    now: () => new Date(clock.t),
    notifier,
  };
  const addAuto = async (id: string, providerId: string) => {
    await repos.accounts.create({ id, providerId, label: id, authMethod: 'apiKey', createdAt: 1 });
    await store.save(id, { type: 'apiKey', key: 'k' });
  };
  return { db, repos, deps, sent, f, clock, addAuto };
}

const manualConfig = (anchor: string) => ({
  planName: 'Max',
  meters: [
    {
      id: 'weekly',
      label: 'Weekly',
      window: { type: 'weekly' as const },
      anchor,
      unit: '%',
      percent: true,
    },
  ],
});

describe('runRefreshCycle', () => {
  it('keeps Codex personal usage and other providers healthy when the public data source fails', async () => {
    const usage = 'https://chatgpt.com/backend-api/wham/usage';
    const s = await setup({
      [usage]: {
        json: {
          rate_limit: {
            primary_window: { used_percent: 40, reset_at: 1791300000 },
          },
        },
      },
      [POE]: { json: { current_point_balance: 100 } },
      [`${SOURCE}api/v1/forecast`]: { status: 401 },
    });
    // Match the production Expo driver's serialized transactions; the basic memory fake
    // rejects overlapping transactions from two otherwise successful provider refreshes.
    const transaction = s.db.transaction;
    let chain: Promise<unknown> = Promise.resolve();
    s.db.transaction = (fn) => {
      const next = chain.then(() => transaction(fn));
      chain = next.catch(() => undefined);
      return next;
    };
    await s.addAuto('p', 'poe');
    await s.repos.accounts.create({
      id: 'c',
      providerId: 'codex',
      label: 'Codex',
      authMethod: 'oauthPkce',
      createdAt: 1,
    });
    const store = new CredentialStore(memoryKv());
    await store.save('c', {
      type: 'oauth',
      accessToken: 'private-codex-token',
      accountId: 'private-account',
    });
    await store.save('p', { type: 'apiKey', key: 'private-poe-key' });
    s.deps.creds = new CredentialManager(store);
    const service = new CodexResetService({
      store: s.repos.settings,
      fetch: s.f.fetch,
      now: () => s.clock.t,
    });
    await service.setEnabled(true);
    const publicWork = service.refresh();
    s.deps.refreshPublicData = async () => {
      await publicWork;
    };
    const result = await runRefreshCycle(s.deps, { force: true });
    await publicWork;
    expect(result.outcomes.c.type).toBe('ok');
    expect(result.outcomes.p.type).toBe('ok');
    expect(await s.repos.health.get('c')).toMatchObject({
      statusType: 'ok',
      failures: 0,
    });
    expect((await s.repos.snapshots.latest('c', 'codex'))?.meters[0].kind).toEqual({
      type: 'percent',
      used: 40,
    });
    for (const call of s.f.calls.filter((c) => c.url.startsWith(SOURCE))) {
      expect(call.headers.Authorization).toBeUndefined();
      expect(call.headers['ChatGPT-Account-Id']).toBeUndefined();
    }
  });

  it('never waits for or fails the personal refresh cycle on auxiliary public work', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    await s.addAuto('p', 'poe');
    s.deps.refreshPublicData = () => new Promise(() => {});
    expect((await runRefreshCycle(s.deps, { force: true })).outcomes.p.type).toBe('ok');
    s.deps.refreshPublicData = async () => {
      throw new Error('source unavailable');
    };
    expect((await runRefreshCycle(s.deps, { force: true })).outcomes.p.type).toBe('ok');
  });

  it('refreshes, evaluates alerts and notifies in one pass', async () => {
    const s = await setup({
      [OR_KEY]: { json: { data: { limit: 10, usage: 9, usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 9 } } },
    });
    await s.addAuto('o', 'openrouter');
    const r = await runRefreshCycle(s.deps, { force: true });
    expect(r.outcomes.o.type).toBe('ok');
    expect(r.alertsSent).toBe(1);
    expect(s.sent[0].title).toContain('90%'); // key spend limit: 9 of 10
    // a second cycle in the same reset cycle does not repeat the alert
    s.clock.t += 5 * 60_000;
    const r2 = await runRefreshCycle(s.deps, { force: true });
    expect(r2.alertsSent).toBe(0);
    expect(s.sent).toHaveLength(1);
  });

  it('re-arms a usage-over alert without a reset time after usage drops, then fires again', async () => {
    const route = (usage: number) => ({
      [OR_KEY]: { json: { data: { limit: 10, usage, usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 0 } } },
    });
    const s = await setup(route(9));
    await s.addAuto('o', 'openrouter');
    await s.repos.settings.setJson('alerts', { thresholds: [0.8], windowReset: false });
    const ruleId = 'o|key_limit|usage-over|0.8';
    const cycleKey = 'o:key_limit:none';

    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(1);
    expect(s.sent).toHaveLength(1);

    s.clock.t += 5 * 60_000;
    s.deps.fetch = fakeFetch(route(8.2)).fetch;
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(0);
    expect(s.sent).toHaveLength(1);

    s.clock.t += 5 * 60_000;
    s.deps.fetch = fakeFetch(route(7.9)).fetch;
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(0);
    expect(await s.repos.alerts.hasFired(ruleId, cycleKey)).toBe(true);
    expect(s.sent).toHaveLength(1);

    s.clock.t += 5 * 60_000;
    s.deps.fetch = fakeFetch(route(5)).fetch;
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(0);
    expect(await s.repos.alerts.hasFired(ruleId, cycleKey)).toBe(false);

    s.clock.t += 5 * 60_000;
    s.deps.fetch = fakeFetch(route(9)).fetch;
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(1);
    expect(s.sent).toHaveLength(2);
  });

  it('keeps historical manual accounts without notifications or network access', async () => {
    const s = await setup({});
    await s.repos.accounts.create({
      id: 'm',
      providerId: 'claude',
      label: 'm',
      authMethod: 'manual',
      createdAt: 1,
      manual: manualConfig('2026-10-04T00:00:00Z'),
    });
    await s.repos.manual.set('m', 'weekly', 96, NOW.toISOString());
    const r = await runRefreshCycle(s.deps);
    expect(r.alertsSent).toBe(0);
    expect(s.f.calls).toHaveLength(0);
    expect((await s.repos.manual.get('m')).weekly.used).toBe(96);
  });

  it('a failing account does not stop others or the alert pass', async () => {
    const s = await setup({
      [POE]: { status: 500 },
      [OR_KEY]: { json: { data: { limit: 10, usage: 9, usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 5, total_usage: 1 } } },
    });
    await s.addAuto('p', 'poe');
    await s.addAuto('o', 'openrouter');
    await s.repos.accounts.create({
      id: 'm',
      providerId: 'claude',
      label: 'm',
      authMethod: 'manual',
      createdAt: 2,
      manual: manualConfig('2026-10-04T00:00:00Z'),
    });
    await s.repos.manual.set('m', 'weekly', 99, NOW.toISOString());
    const r = await runRefreshCycle(s.deps, { force: true });
    expect(r.outcomes.p.type).toBe('failed');
    expect(r.outcomes.o.type).toBe('ok');
    expect(r.alertsSent).toBe(1);
  });

  it('notifies about an expired login once', async () => {
    const s = await setup({ [POE]: { status: 401 } });
    await s.addAuto('p', 'poe');
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(1);
    expect(s.sent[0].kind).toBe('auth-expired');
    expect((await runRefreshCycle(s.deps, { force: true })).alertsSent).toBe(0);
  });

  it('shares one in-flight cycle between concurrent callers', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    await s.addAuto('p', 'poe');
    const [a, b] = await Promise.all([
      runRefreshCycle(s.deps, { force: true }),
      runRefreshCycle(s.deps, { force: true }),
    ]);
    expect(a).toBe(b);
    expect(s.f.calls.filter((x) => x.url === POE)).toHaveLength(1); // one shared run, not two
  });

  it('queues one real force cycle behind normal work and shares concurrent force callers', async () => {
    const s = await setup({});
    await s.addAuto('p', 'poe');
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const entered = new Promise<void>((resolve) => (started = resolve));
    const fetch = jest.fn(async (_input: RequestInfo | URL) => {
      started();
      await gate;
      return new Response(JSON.stringify({ current_point_balance: 7 }));
    });
    s.deps.fetch = fetch as typeof globalThis.fetch;
    const normal = runRefreshCycle(s.deps);
    await entered;
    const force = runRefreshCycle(s.deps, { force: true });
    expect(runRefreshCycle(s.deps, { force: true })).toBe(force);
    expect(runRefreshCycle(s.deps)).toBe(normal);
    expect(fetch).toHaveBeenCalledTimes(1);
    release();
    expect((await normal).outcomes.p.type).toBe('ok');
    expect((await force).outcomes.p.type).toBe('ok');
    expect(fetch.mock.calls.filter(([url]) => url === POE)).toHaveLength(2);
  });

  it('queues disjoint retries and full refreshes without changing the requested selection', async () => {
    const s = await setup({});
    await s.addAuto('a', 'poe');
    await s.addAuto('b', 'poe');
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const entered = new Promise<void>((resolve) => (started = resolve));
    const fetch = jest.fn(async () => {
      started();
      await gate;
      return new Response('{}', { status: 401 });
    });
    s.deps.fetch = fetch as typeof globalThis.fetch;
    const first = runRefreshCycle(s.deps, { force: true, accountIds: ['a'] });
    await entered;
    expect(runRefreshCycle(s.deps, { accountIds: ['a'] })).toBe(first);
    const selected = ['b'];
    const second = runRefreshCycle(s.deps, { force: true, accountIds: selected });
    selected.push('a');
    expect(runRefreshCycle(s.deps, { force: true, accountIds: ['b'] })).toBe(second);
    const full = runRefreshCycle(s.deps, { force: true });
    expect(full).not.toBe(first);
    expect(full).not.toBe(second);
    release();
    expect(Object.keys((await first).outcomes)).toEqual(['a']);
    expect(Object.keys((await second).outcomes)).toEqual(['b']);
    expect(Object.keys((await full).outcomes).sort()).toEqual(['a', 'b']);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('counts queued wait in the budget and runs force after a timed-out predecessor fails', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 8 } } });
    await s.addAuto('p', 'poe');
    let reject!: (error: Error) => void;
    const gate = new Promise<never>((_, fail) => (reject = fail));
    const list = jest.spyOn(s.repos.accounts, 'list').mockImplementationOnce(() => gate);
    const previous = runRefreshCycle(s.deps, { budgetMs: 5 });
    const force = runRefreshCycle(s.deps, { force: true, budgetMs: 5 });
    expect((await previous).timedOut).toBe(true);
    expect((await force).timedOut).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(s.f.calls).toHaveLength(0);
    const completed = new Promise<LateRefreshCompletion>((resolve) => {
      subscribeLateRefreshCompletion((event) => {
        if (event.type === 'completed') resolve(event);
      });
    });
    reject(new Error('injected database failure'));
    expect(await completed).toMatchObject({
      type: 'completed',
      result: { outcomes: { p: { type: 'ok' } } },
    });
    expect(s.f.calls.filter(({ url }) => url === POE)).toHaveLength(1);
    expect((await runRefreshCycle(s.deps, { force: true })).timedOut).toBe(false);
  });

  it('returns within the time budget even if the work is slow, without starting a second cycle', async () => {
    const s = await setup({});
    await s.addAuto('p', 'poe');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.deps.fetch = (async () => {
      await gate;
      return new Response(JSON.stringify({ current_point_balance: 1 }));
    }) as typeof fetch;
    const slow = await runRefreshCycle(s.deps, { force: true, budgetMs: 20 });
    expect(slow.timedOut).toBe(true);
    // still running in the background: a new call joins it rather than overlapping
    const joined = runRefreshCycle(s.deps, { force: true, budgetMs: 5000 });
    release();
    expect((await joined).timedOut).toBe(true); // same shared promise as the timed-out one
    await new Promise((r) => setTimeout(r, 20));
    // after the real work finished, a fresh cycle is allowed again
    s.deps.fetch = fakeFetch({ [POE]: { json: { current_point_balance: 2 } } }).fetch;
    expect((await runRefreshCycle(s.deps, { force: true })).timedOut).toBe(false);
  });

  it('publishes the final result once when timed-out work really completes', async () => {
    const s = await setup({});
    await s.addAuto('p', 'poe');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.deps.fetch = (async () => {
      await gate;
      return new Response(JSON.stringify({ current_point_balance: 7 }));
    }) as typeof fetch;
    const observer = jest.fn();
    subscribeLateRefreshCompletion(observer);
    // A broken observer cannot block the next observer or keep the cycle locked.
    subscribeLateRefreshCompletion(() => {
      throw new Error('unmounted UI');
    });
    const completed = new Promise<LateRefreshCompletion>((resolve) => {
      subscribeLateRefreshCompletion(resolve);
    });

    expect((await runRefreshCycle(s.deps, { force: true, budgetMs: 5 })).timedOut).toBe(true);
    expect(observer).not.toHaveBeenCalled();
    release();
    const event = await completed;
    expect(event).toMatchObject({ type: 'completed', result: { timedOut: false } });
    if (event.type !== 'completed') throw new Error('expected a completed cycle');
    expect(event.result.outcomes.p.type).toBe('ok');
    expect(observer).toHaveBeenCalledTimes(1);
    expect((await s.repos.snapshots.latest('p', 'poe'))?.meters[0].kind).toMatchObject({
      value: 7,
    });
    expect((await runRefreshCycle(s.deps, { force: true })).timedOut).toBe(false);
    expect(observer).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes late-completion observers and reports late failures without raw errors', async () => {
    const s = await setup({});
    let reject!: (error: Error) => void;
    const gate = new Promise<never>((_, fail) => (reject = fail));
    jest.spyOn(s.repos.accounts, 'list').mockImplementationOnce(() => gate);
    const removed = jest.fn();
    const unsubscribe = subscribeLateRefreshCompletion(removed);
    unsubscribe();
    const completed = new Promise<LateRefreshCompletion>((resolve) => {
      subscribeLateRefreshCompletion(resolve);
    });
    expect((await runRefreshCycle(s.deps, { budgetMs: 5 })).timedOut).toBe(true);
    reject(new Error('private storage details'));
    expect(await completed).toEqual({ type: 'failed' });
    expect(removed).not.toHaveBeenCalled();
    expect((await runRefreshCycle(s.deps)).timedOut).toBe(false);
  });

  it('limits a requested retry to those account IDs and publishes once for the batch', async () => {
    const s = await setup({
      [POE]: { json: { current_point_balance: 10 } },
      [OR_KEY]: { json: { data: { limit: 10, usage: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 1 } } },
    });
    await s.addAuto('p', 'poe');
    await s.addAuto('o', 'openrouter');
    const publish = jest.fn().mockResolvedValue(undefined);
    s.deps.publish = publish;
    const r = await runRefreshCycle(s.deps, { force: true, accountIds: ['p', 'p', 'removed'] });
    expect(Object.keys(r.outcomes)).toEqual(['p']);
    expect(s.f.calls.filter((call) => call.url === POE)).toHaveLength(1);
    expect(s.f.calls.some((call) => call.url.startsWith('https://openrouter.ai'))).toBe(false);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('prunes old data at most once a day', async () => {
    const s = await setup({});
    expect((await runRefreshCycle(s.deps)).pruned).toBe(true);
    expect((await runRefreshCycle(s.deps)).pruned).toBe(false);
    s.clock.t += 25 * 3_600_000;
    expect((await runRefreshCycle(s.deps)).pruned).toBe(true);
  });

  it('propagates database failures instead of reporting an empty success, then permits retry', async () => {
    const s = await setup({});
    const failure = new Error('db down');
    const list = jest.spyOn(s.repos.accounts, 'list').mockRejectedValueOnce(failure);
    await expect(runRefreshCycle(s.deps)).rejects.toBe(failure);
    expect((await runRefreshCycle(s.deps)).timedOut).toBe(false);
    list.mockRestore();
  });

  it('propagates failures after accounts refresh instead of discarding the completed work', async () => {
    const s = await setup({ [POE]: { json: { current_point_balance: 1 } } });
    await s.addAuto('p', 'poe');
    const failure = new Error('prune failed');
    jest.spyOn(s.repos.snapshots, 'prune').mockRejectedValueOnce(failure);
    await expect(runRefreshCycle(s.deps, { force: true })).rejects.toBe(failure);
    expect(await s.repos.snapshots.latest('p', 'poe')).not.toBeNull();
  });

  it('keeps the cycle lock until timed-out work rejects, then permits retry', async () => {
    const s = await setup({});
    let reject!: (error: Error) => void;
    const gate = new Promise<never>((_, fail) => (reject = fail));
    const list = jest.spyOn(s.repos.accounts, 'list').mockImplementationOnce(() => gate);
    const cycle = runRefreshCycle(s.deps, { budgetMs: 10 });
    expect((await cycle).timedOut).toBe(true);
    expect(runRefreshCycle(s.deps)).toBe(cycle);
    reject(new Error('late database failure'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await runRefreshCycle(s.deps)).timedOut).toBe(false);
    list.mockRestore();
  });
});

describe('runAccountRefreshCycle', () => {
  it('refreshes one account, evaluates and dispatches alerts, and publishes views', async () => {
    const s = await setup({
      [OR_KEY]: { json: { data: { limit: 10, usage: 9, usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 9 } } },
    });
    await s.addAuto('o', 'openrouter');
    const publish = jest.fn().mockResolvedValue(undefined);
    s.deps.publish = publish;

    const outcome = await runAccountRefreshCycle(s.deps, 'o', { force: true });

    expect(outcome.type).toBe('ok');
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].title).toContain('90%');
    expect(publish).toHaveBeenCalledTimes(1);
    const [views, publishedAt] = publish.mock.calls[0] as [AccountView[], Date];
    expect(views.find((v) => v.account.id === 'o')?.snapshot).toBeTruthy();
    expect(publishedAt).toBeInstanceOf(Date);

    // the same reset cycle does not repeat the alert on the next refresh
    await runAccountRefreshCycle(s.deps, 'o', { force: true });
    expect(s.sent).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('only refreshes the requested account and publishes once', async () => {
    const s = await setup({
      [POE]: { json: { current_point_balance: 1 } },
      [OR_KEY]: { json: { data: { limit: 10, usage: 9, usage_daily: 1 } } },
      [OR_CREDITS]: { json: { data: { total_credits: 10, total_usage: 9 } } },
    });
    await s.addAuto('p', 'poe');
    await s.addAuto('o', 'openrouter');
    const publish = jest.fn().mockResolvedValue(undefined);
    s.deps.publish = publish;

    const outcome = await runAccountRefreshCycle(s.deps, 'p', { force: true });

    expect(outcome.type).toBe('ok');
    expect(s.f.calls.filter((c) => c.url === POE)).toHaveLength(1);
    expect(s.f.calls.some((c) => c.url.startsWith('https://openrouter.ai'))).toBe(false);
    expect(s.sent).toHaveLength(0);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
