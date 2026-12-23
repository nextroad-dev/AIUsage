import { dispatchAlerts, dispatchOneOffAlert, type Notifier } from '@/alerts/dispatch';
import {
  applySpendCap,
  balanceLowRuleFor,
  choiceFor,
  DEFAULT_ALERT_SETTINGS,
  evaluateAlerts,
  mergeAlertSettings,
  REARM_HYSTERESIS,
  rearmableAlerts,
  spendCapRuleFor,
  type AlertEvent,
  type AlertSettings,
} from '@/alerts/evaluate';
import type { Meter, UsageSnapshot } from '@/core/types';
import type { AccountView } from '@/data/summary';
import { migrate } from '@/db/migrations';
import { createRepos, type AlertRule } from '@/db/repos';
import { memoryDriver } from '@/test-utils/sqlite';

const NOW = new Date('2026-10-06T12:00:00Z');
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

const pct = (id: string, used: number, resetsAt?: string, model?: string): Meter => ({
  id,
  label: id === 'weekly' ? 'Weekly' : '5-hour window',
  kind: { type: 'percent', used },
  scope: model ? { type: 'model', name: model } : { type: 'overall' },
  resetsAt,
});

const view = (meters: Meter[], over: Partial<AccountView> = {}): AccountView => {
  const snapshot: UsageSnapshot = {
    providerId: 'zai',
    accountId: 'a',
    fetchedAt: NOW.toISOString(),
    meters,
    status: { type: 'ok' },
  };
  return {
    account: {
      id: 'a',
      providerId: 'zai',
      label: 'Work',
      authMethod: 'apiKey',
      sortOrder: 0,
      createdAt: 1,
    },
    meta: { id: 'zai', name: 'GLM', automation: 'spec', auth: ['apiKey'] },
    snapshot,
    health: { accountId: 'a', failures: 0, statusType: 'ok', lastSuccessAt: NOW.getTime() },
    source: 'auto',
    ...over,
  };
};

const run = (
  views: AccountView[],
  settings: Partial<AlertSettings> = {},
  overrides: AlertRule[] = [],
) =>
  evaluateAlerts({
    views,
    // the threshold suites look at immediate alerts; scheduled reset notices have their own suite
    settings: mergeAlertSettings({ windowReset: false, ...settings }),
    overrides,
    now: NOW,
  });

describe('mergeAlertSettings', () => {
  it('fills defaults and sanitizes thresholds', () => {
    expect(mergeAlertSettings(null)).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(
      mergeAlertSettings({ thresholds: [0.95, 0.8, 0.8, -1, 0, 9, NaN as never] }).thresholds,
    ).toEqual([0.8, 0.95]);
    // a stored setting from the removed "remind me before a reset" rule is dropped
    expect(mergeAlertSettings({ resetSoon: { enabled: true } } as never)).not.toHaveProperty(
      'resetSoon',
    );
    expect(mergeAlertSettings({ enabled: false }).enabled).toBe(false);
    expect(DEFAULT_ALERT_SETTINGS.paceExhaust).toBe(false);
    expect(mergeAlertSettings({ paceExhaust: true }).paceExhaust).toBe(true);
  });
});

describe('usage-over rule', () => {
  it('fires nothing below the first threshold', () => {
    expect(run([view([pct('weekly', 79, inHours(10))])])).toEqual([]);
  });

  it('fires for the highest crossed threshold and reports the lower ones for silent marking', () => {
    const [e] = run([view([pct('weekly', 96, inHours(5))])]);
    expect(e.kind).toBe('usage-over');
    expect(e.title).toBe('Weekly at 96%');
    expect(e.body).toBe('GLM (Work): resets in 5h 0m.');
    expect(e.ruleId).toContain('|usage-over|0.95');
    expect(e.alsoMarkFired?.map((x) => x.ruleId)).toEqual([
      expect.stringContaining('|usage-over|0.8'),
    ]);
  });

  it('uses the model in the title and keeps separate rules per model', () => {
    const events = run([
      view([pct('weekly', 85, inHours(5), 'opus'), pct('weekly', 85, inHours(5), 'sonnet')]),
    ]);
    expect(events).toHaveLength(2);
    expect(events[0].title).toContain('Weekly (opus)');
    expect(new Set(events.map((e) => e.ruleId)).size).toBe(2);
  });

  it('ignores meters without a ratio (balances) and snapshots from a finished cycle', () => {
    const balance: Meter = {
      id: 'credits',
      label: 'Credits',
      kind: { type: 'balance', value: 1, unit: 'USD' },
      scope: { type: 'overall' },
    };
    expect(run([view([balance])])).toEqual([]);
    expect(run([view([pct('weekly', 99, inHours(-1))])])).toEqual([]); // reset already passed
  });

  it('never alerts for read-only historical accounts, before or after a reset', () => {
    for (const hours of [-1, 5])
      expect(run([view([pct('weekly', 99, inHours(hours))], { source: 'legacy' })])).toEqual([]);
  });

  it('respects the global switch and custom thresholds', () => {
    expect(run([view([pct('weekly', 99, inHours(5))])], { enabled: false })).toEqual([]);
    expect(run([view([pct('weekly', 75, inHours(5))])], { thresholds: [0.7] })).toHaveLength(1);
    expect(run([view([pct('weekly', 99, inHours(5))])], { thresholds: [] })).toEqual([]);
  });

  it('applies per-meter overrides: off, or a single custom threshold', () => {
    const rule = (over: Partial<AlertRule>): AlertRule => ({
      id: 'o',
      accountId: 'a',
      meterId: 'weekly',
      kind: 'usage-over',
      threshold: 1,
      enabled: true,
      ...over,
    });
    const v = [view([pct('weekly', 85, inHours(5)), pct('session', 85, inHours(1))])];
    expect(run(v, {}, [rule({ enabled: false })]).map((e) => e.title)).toEqual([
      expect.stringContaining('5-hour window'),
    ]);
    expect(run(v, {}, [rule({ threshold: 0.9 })]).map((e) => e.title)).toEqual([
      expect.stringContaining('5-hour window'),
    ]);
    expect(run(v, {}, [rule({ threshold: 0.8 })])).toHaveLength(2);
    // an override for another model or account does not apply
    expect(
      run(v, {}, [
        rule({ enabled: false, model: 'opus' }),
        rule({ enabled: false, accountId: 'zzz' }),
      ]),
    ).toHaveLength(2);
  });
});

describe('rearmableAlerts', () => {
  const usageView = (used: number, resetsAt?: string) => view([pct('key_limit', used, resetsAt)]);
  const rearm = (
    views: AccountView[],
    settings: Partial<AlertSettings> = {},
    rules: AlertRule[] = [],
  ) => rearmableAlerts({ views, settings: mergeAlertSettings(settings), overrides: rules });

  it('re-arms a meter without a reset time only once usage drops below threshold minus hysteresis', () => {
    expect(REARM_HYSTERESIS).toBe(0.02);
    expect(rearm([usageView(86)], { thresholds: [0.8] })).toEqual([]);
    expect(rearm([usageView(79)], { thresholds: [0.8] })).toEqual([]); // inside the 2% band
    expect(rearm([usageView(50)], { thresholds: [0.8] })).toEqual([
      { ruleId: 'a|key_limit|usage-over|0.8', cycleKey: 'a:key_limit:none' },
    ]);
    expect(rearm([usageView(0)], { thresholds: [0.8] })).toHaveLength(1);
  });

  it('never re-arms meters with a reset time, disabled alerts, off overrides or inactive accounts', () => {
    expect(rearm([usageView(50, inHours(5))])).toEqual([]);
    expect(rearm([usageView(50)], { enabled: false })).toEqual([]);
    expect(rearm([view([pct('key_limit', 50)], { source: 'legacy' })])).toEqual([]);
    expect(rearm([view([pct('key_limit', 50)], { paused: true })])).toEqual([]);
    const rule = (over: Partial<AlertRule> = {}): AlertRule => ({
      id: 'o',
      accountId: 'a',
      meterId: 'key_limit',
      kind: 'usage-over',
      threshold: 0.9,
      enabled: true,
      ...over,
    });
    expect(rearm([usageView(50)], {}, [rule({ enabled: false })])).toEqual([]);
    expect(rearm([usageView(89)], {}, [rule()])).toEqual([]);
    expect(rearm([usageView(87)], {}, [rule()])).toEqual([
      { ruleId: 'a|key_limit|usage-over|0.9', cycleKey: 'a:key_limit:none' },
    ]);
    expect(rearm([usageView(0)], { thresholds: [] }, [rule()])).toHaveLength(1);
  });

  it('fires, stays fired inside hysteresis, re-arms after a drop and fires again', async () => {
    const db = memoryDriver();
    await migrate(db);
    const repos = createRepos(db);
    const sent: AlertEvent[] = [];
    const notifier: Notifier = {
      permission: async () => 'granted',
      send: async (e) => void sent.push(e),
      scheduled: async () => [],
      cancel: async () => undefined,
    };
    const settings = mergeAlertSettings({ thresholds: [0.8], windowReset: false });
    const ruleId = 'a|key_limit|usage-over|0.8';
    const cycle = 'a:key_limit:none';
    const runCycle = async (used: number) => {
      const views = [usageView(used)];
      const events = evaluateAlerts({
        views,
        settings,
        overrides: [],
        now: NOW,
      });
      const list = rearmableAlerts({ views, settings, overrides: [] });
      return dispatchAlerts(events, {
        alerts: repos.alerts,
        notifier,
        now: () => NOW.getTime(),
        rearm: list,
      });
    };

    expect(await runCycle(85)).toEqual({ sent: 1, skipped: 0 });
    expect(sent).toHaveLength(1);
    // still above the threshold: already fired in this cycle
    expect(await runCycle(82)).toEqual({ sent: 0, skipped: 1 });
    // 79% is inside the 2% hysteresis band: not re-armed
    expect(await runCycle(79)).toEqual({ sent: 0, skipped: 0 });
    expect(await repos.alerts.hasFired(ruleId, cycle)).toBe(true);
    // 50% means a new key or higher cap: re-armed
    expect(await runCycle(50)).toEqual({ sent: 0, skipped: 0 });
    expect(await repos.alerts.hasFired(ruleId, cycle)).toBe(false);
    // crossing 80% again fires again
    expect(await runCycle(85)).toEqual({ sent: 1, skipped: 0 });
    expect(sent).toHaveLength(2);
  });
});

describe('reset notices for windows that are not used up', () => {
  it('never fire for an unused or partly used window, however often its reset time moves', () => {
    // an idle 5-hour window reports a reset a full window ahead on every refresh
    const settings = { windowReset: true, resetSoon: { enabled: true, hours: 6 } } as never;
    for (const hours of [5, 4.9, 4.8]) {
      for (const used of [0, 20, 99]) {
        const events = run([view([pct('session', used, inHours(hours))])], settings);
        expect(events.filter((e) => e.kind !== 'usage-over')).toEqual([]);
      }
    }
  });
});

describe('auth-expired rule', () => {
  const expired = view([pct('weekly', 10, inHours(5))], {
    health: { accountId: 'a', failures: 0, statusType: 'authExpired', lastSuccessAt: 111 },
  });
  it('fires once per expiry (key changes only after a new success)', () => {
    const [e] = run([expired]);
    expect(e.kind).toBe('auth-expired');
    expect(e.title).toBe('Sign in again');
    expect(e.body).toBe('GLM (Work): the login was rejected, usage cannot update.');
    const later = view([], {
      health: {
        accountId: 'a',
        failures: 0,
        statusType: 'authExpired',
        lastSuccessAt: 111,
        lastAttemptAt: 999,
      },
    });
    expect(run([later])[0].cycleKey).toBe(e.cycleKey);
    const again = view([], {
      health: { accountId: 'a', failures: 0, statusType: 'authExpired', lastSuccessAt: 222 },
    });
    expect(run([again])[0].cycleKey).not.toBe(e.cycleKey);
  });
  it('can be turned off', () => {
    expect(run([expired], { authExpired: false })).toEqual([]);
  });
});

describe('window-reset rule', () => {
  const resets = (
    views: AccountView[],
    over: Partial<AlertSettings> = {},
    rules: AlertRule[] = [],
  ) => run(views, { windowReset: true, ...over }, rules).filter((e) => e.kind === 'window-reset');

  it('schedules an expected-reset reminder without claiming confirmed quota recovery', () => {
    const [e] = resets([view([pct('session', 100, inHours(2))])]);
    expect(e.at).toBe(NOW.getTime() + 2 * 3_600_000);
    expect(e.title).toBe('5-hour window reset time reached');
    expect(e.body).toBe(
      'GLM (Work): the expected reset time has arrived. Refresh to confirm your quota.',
    );
    expect(e.ruleId).toBe('a|session|window-reset');
  });

  it('counts a window that reads as 100% as used up', () => {
    expect(resets([view([pct('session', 99.6, inHours(2))])])).toHaveLength(1);
  });

  it('stays quiet for unused or not yet used-up windows, when turned off, or when muted', () => {
    expect(resets([view([pct('session', 0, inHours(2))])])).toEqual([]);
    expect(resets([view([pct('session', 90, inHours(2))])])).toEqual([]);
    expect(resets([view([pct('session', 100, inHours(2))])], { windowReset: false })).toEqual([]);
    const off: AlertRule = {
      id: 'o',
      accountId: 'a',
      meterId: 'session',
      kind: 'usage-over',
      threshold: 1,
      enabled: false,
    };
    expect(resets([view([pct('session', 100, inHours(2))])], {}, [off])).toEqual([]);
  });
});

describe('renewal-soon rule', () => {
  const withRenewal = (days: number): AccountView => {
    const v = view([pct('weekly', 10, inHours(30))]);
    return { ...v, snapshot: { ...v.snapshot!, renewsAt: inHours(days * 24) } };
  };
  const renewals = (v: AccountView, over: Partial<AlertSettings> = {}) =>
    run([v], over).filter((e) => e.kind === 'renewal-soon');

  it('reminds within the chosen number of days, once per renewal date', () => {
    const [e] = renewals(withRenewal(2));
    expect(e.title).toMatch(/^Plan ends /);
    expect(e.body).toBe('GLM (Work): ends or renews in 2 days.');
    expect(e.cycleKey).toBe(`a:renew:${Date.parse(inHours(48))}`);
  });

  it('waits until the reminder window opens and respects the switch', () => {
    expect(renewals(withRenewal(5))).toEqual([]);
    expect(renewals(withRenewal(5), { renewal: { enabled: true, days: 7 } })).toHaveLength(1);
    expect(renewals(withRenewal(1), { renewal: { enabled: false, days: 3 } })).toEqual([]);
  });
});

describe('balance-low rule', () => {
  const balance = (value: number, unit = 'USD', model?: string): Meter => ({
    id: 'credits',
    label: 'Credits',
    kind: { type: 'balance', value, unit },
    scope: model ? { type: 'model', name: model } : { type: 'overall' },
  });
  const rule = (over: Partial<AlertRule> = {}): AlertRule => ({
    id: 'r',
    accountId: 'a',
    meterId: 'credits',
    kind: 'balance-low',
    threshold: 5,
    enabled: true,
    ...over,
  });
  const lowEvents = (views: AccountView[], rules: AlertRule[]) =>
    run(views, {}, rules).filter((e) => e.kind === 'balance-low');

  it('fires while the balance is at or below the enabled rule threshold, once per local day', () => {
    const [e] = lowEvents([view([balance(3)])], [rule()]);
    expect(e.kind).toBe('balance-low');
    expect(e.title).toBe('Credits is low');
    expect(e.body).toBe('GLM (Work): $3.00 left (below $5.00).');
    expect(e.ruleId).toBe('a|credits|balance-low');
    expect(e.cycleKey).toBe(
      `a:credits:low:${NOW.getFullYear()}-${String(NOW.getMonth() + 1).padStart(2, '0')}-${String(
        NOW.getDate(),
      ).padStart(2, '0')}`,
    );
    expect(lowEvents([view([balance(5)])], [rule()])).toHaveLength(1);
  });

  it('stays quiet without a rule, above the threshold, or when disabled', () => {
    expect(lowEvents([view([balance(1)])], [])).toEqual([]);
    expect(lowEvents([view([balance(6)])], [rule()])).toEqual([]);
    expect(lowEvents([view([balance(1)])], [rule({ enabled: false })])).toEqual([]);
    expect(
      balanceLowRuleFor([rule({ id: 'x', kind: 'usage-over' })], 'a', balance(1)),
    ).toBeUndefined();
  });

  it('matches the model scope in the rule and meter key', () => {
    const m = balance(1, 'credits', 'opus');
    const matched = balanceLowRuleFor([rule({ model: 'opus' })], 'a', m);
    expect(matched?.threshold).toBe(5);
    expect(balanceLowRuleFor([rule({ model: 'sonnet' })], 'a', m)).toBeUndefined();
    const [e] = lowEvents([view([m])], [rule({ model: 'opus', threshold: 2 })]);
    expect(e.title).toBe('Credits (opus) is low');
    expect(e.body).toBe('GLM (Work): 1 credits left (below 2 credits).');
  });
});

describe('spend-over rule', () => {
  const spend = (used: number, resetsAt?: string): Meter => ({
    id: 'spend',
    label: 'Spend',
    kind: { type: 'amount', used, unit: 'USD' },
    scope: { type: 'overall' },
    resetsAt,
  });
  const rule = (over: Partial<AlertRule> = {}): AlertRule => ({
    id: 'r',
    accountId: 'a',
    meterId: 'spend',
    kind: 'spend-over',
    threshold: 10,
    enabled: true,
    ...over,
  });
  const capEvents = (views: AccountView[], rules: AlertRule[]) =>
    run(views, {}, rules).filter((e) => e.kind === 'spend-over');

  it('fires when unlimited spend reaches the budget, keyed by reset cycle and threshold', () => {
    const resetsAt = inHours(48);
    const [e] = capEvents([view([spend(12, resetsAt)])], [rule()]);
    expect(e.kind).toBe('spend-over');
    expect(e.title).toBe('Spend reached budget');
    expect(e.body).toBe('GLM (Work): spent $12.00 of $10.00.');
    expect(e.ruleId).toBe('a|spend|spend-over');
    expect(e.cycleKey).toBe(`a:spend:cap:${resetsAt}:10`);
    expect(capEvents([view([spend(10, resetsAt)])], [rule()])).toHaveLength(1);
  });

  it('falls back to the local month when the meter has no reset time', () => {
    const [e] = capEvents([view([spend(20)])], [rule()]);
    expect(e.cycleKey).toBe(
      `a:spend:cap:${NOW.getFullYear()}-${String(NOW.getMonth() + 1).padStart(2, '0')}:10`,
    );
  });

  it('stays quiet below the budget, without a rule, when disabled, or for limited meters', () => {
    expect(capEvents([view([spend(9)])], [rule()])).toEqual([]);
    expect(capEvents([view([spend(20)])], [])).toEqual([]);
    expect(capEvents([view([spend(20)])], [rule({ enabled: false })])).toEqual([]);
    const limited: Meter = {
      id: 'spend',
      label: 'Spend',
      kind: { type: 'amount', used: 12, limit: 20, unit: 'USD' },
      scope: { type: 'overall' },
    };
    expect(capEvents([view([limited])], [rule()])).toEqual([]);
    expect(spendCapRuleFor([rule({ kind: 'usage-over' })], 'a', spend(1))).toBeUndefined();
  });

  it('applySpendCap only fills in a missing limit for unlimited amount meters', () => {
    const unlimited = spend(4);
    const capped = applySpendCap(unlimited, 25);
    expect(capped).toEqual({
      ...unlimited,
      kind: { type: 'amount', used: 4, limit: 25, unit: 'USD' },
    });
    expect(unlimited.kind).toEqual({ type: 'amount', used: 4, unit: 'USD' });
    expect(applySpendCap(unlimited)).toBe(unlimited);
    expect(applySpendCap(unlimited, 0)).toBe(unlimited);
    expect(applySpendCap(unlimited, -5)).toBe(unlimited);
    const limited: Meter = {
      ...unlimited,
      kind: { type: 'amount', used: 4, limit: 10, unit: 'USD' },
    };
    expect(applySpendCap(limited, 25)).toBe(limited);
    expect(applySpendCap(pct('weekly', 50), 25).kind).toEqual({ type: 'percent', used: 50 });
  });
});

describe('pace-exhaust rule', () => {
  const m = pct('weekly', 50, inHours(50));
  const withForecast = (at: number | undefined): AccountView =>
    view([m], {
      forecasts: at === undefined ? undefined : { weekly: { kind: 'measured', at } },
    });

  it('warns once per reset cycle when a forecast lands before the reset', () => {
    const [e] = run([withForecast(NOW.getTime() + 2 * 3_600_000)], { paceExhaust: true }).filter(
      (x) => x.kind === 'pace-exhaust',
    );
    expect(e.kind).toBe('pace-exhaust');
    expect(e.title).toBe('Weekly running fast');
    expect(e.body).toBe('GLM (Work): runs out in 2h 0m at this pace.');
    expect(e.ruleId).toBe('a|weekly|pace-exhaust');
    expect(e.cycleKey).toBe(`a:weekly:${inHours(50)}`);
  });

  it('is off by default and respects the switch, off overrides and missing/past forecasts', () => {
    const v = withForecast(NOW.getTime() + 2 * 3_600_000);
    expect(run([v]).filter((e) => e.kind === 'pace-exhaust')).toEqual([]);
    const off: AlertRule = {
      id: 'o',
      accountId: 'a',
      meterId: 'weekly',
      kind: 'usage-over',
      threshold: 1,
      enabled: false,
    };
    expect(run([v], { paceExhaust: true }, [off]).filter((e) => e.kind === 'pace-exhaust')).toEqual(
      [],
    );
    expect(run([withForecast(undefined)], { paceExhaust: true })).toEqual([]);
    expect(run([withForecast(NOW.getTime() - 1)], { paceExhaust: true })).toEqual([]);
    expect(run([withForecast(Number.NaN)], { paceExhaust: true })).toEqual([]);
    const possible = view([m], { forecasts: { weekly: { kind: 'possible' } } });
    expect(run([possible], { paceExhaust: true }).filter((e) => e.kind === 'pace-exhaust')).toEqual(
      [],
    );
  });

  it('does not fire for a used-up window or for a finished cycle', () => {
    const usedUp = view([pct('weekly', 99.6, inHours(50))], {
      forecasts: { weekly: { kind: 'measured', at: NOW.getTime() + 2 * 3_600_000 } },
    });
    expect(run([usedUp], { paceExhaust: true }).filter((e) => e.kind === 'pace-exhaust')).toEqual(
      [],
    );
    const pastReset = view([pct('weekly', 50, inHours(-1))], {
      forecasts: { weekly: { kind: 'measured', at: NOW.getTime() + 2 * 3_600_000 } },
    });
    expect(
      run([pastReset], { paceExhaust: true }).filter((e) => e.kind === 'pace-exhaust'),
    ).toEqual([]);
  });
});

describe('paused accounts and manual renewals', () => {
  const balanceMeter = (value: number): Meter => ({
    id: 'credits',
    label: 'Credits',
    kind: { type: 'balance', value, unit: 'USD' },
    scope: { type: 'overall' },
  });
  const unlimitedSpend = (used: number): Meter => ({
    id: 'spend',
    label: 'Spend',
    kind: { type: 'amount', used, unit: 'USD' },
    scope: { type: 'overall' },
  });

  it('skips every alert for paused accounts', () => {
    const resetsAt = inHours(5);
    const v = view([pct('weekly', 99, resetsAt), balanceMeter(1), unlimitedSpend(20)], {
      paused: true,
      health: { accountId: 'a', failures: 0, statusType: 'authExpired', lastSuccessAt: 1 },
      forecasts: { weekly: { kind: 'measured', at: NOW.getTime() + 3_600_000 } },
      snapshot: {
        providerId: 'zai',
        accountId: 'a',
        fetchedAt: NOW.toISOString(),
        renewsAt: inHours(24),
        meters: [pct('weekly', 99, resetsAt), balanceMeter(1), unlimitedSpend(20)],
        status: { type: 'ok' },
      },
    });
    const rules: AlertRule[] = [
      {
        id: 'b',
        accountId: 'a',
        meterId: 'credits',
        kind: 'balance-low',
        threshold: 5,
        enabled: true,
      },
      {
        id: 's',
        accountId: 'a',
        meterId: 'spend',
        kind: 'spend-over',
        threshold: 10,
        enabled: true,
      },
    ];
    expect(run([v], { windowReset: true, paceExhaust: true }, rules)).toEqual([]);
  });

  it('uses a manual renewal date when the snapshot has none, and ignores paused accounts', () => {
    const base = view([pct('weekly', 10, inHours(30))]);
    const manual = { ...base, manualRenewsAt: inHours(48) };
    const [e] = run([manual]).filter((x) => x.kind === 'renewal-soon');
    expect(e.cycleKey).toBe(`a:renew:${Date.parse(inHours(48))}`);
    expect(e.body).toBe('GLM (Work): ends or renews in 2 days.');
    expect(run([{ ...manual, paused: true }]).filter((x) => x.kind === 'renewal-soon')).toEqual([]);
  });
});

describe('choiceFor', () => {
  const m = pct('weekly', 1);
  const rule = (over: Partial<AlertRule>): AlertRule => ({
    id: 'o',
    accountId: 'a',
    meterId: 'weekly',
    kind: 'usage-over',
    threshold: 0.9,
    enabled: true,
    ...over,
  });
  it('maps rules to UI choices', () => {
    expect(choiceFor([], 'a', m)).toBe('default');
    expect(choiceFor([rule({})], 'a', m)).toBe(0.9);
    expect(choiceFor([rule({ enabled: false })], 'a', m)).toBe('off');
  });
});

describe('dispatchAlerts', () => {
  async function setup(
    permission: 'granted' | 'denied' | 'undetermined' = 'granted',
    failSend = false,
  ) {
    const db = memoryDriver();
    await migrate(db);
    const repos = createRepos(db);
    const sent: AlertEvent[] = [];
    // pending scheduled notifications, by identifier, as the OS would keep them
    const pending = new Set<string>();
    const notifier: Notifier = {
      permission: async () => permission,
      send: async (e) => {
        if (failSend) throw new Error('os refused');
        sent.push(e);
        if (e.at !== undefined) pending.add(e.ruleId);
      },
      scheduled: async () => [...pending],
      cancel: async (id) => void pending.delete(id),
    };
    return {
      repos,
      sent,
      pending,
      deps: { alerts: repos.alerts, notifier, now: () => NOW.getTime() },
    };
  }

  const event = (over: Partial<AlertEvent> = {}): AlertEvent => ({
    ruleId: 'r|0.95',
    cycleKey: 'c1',
    kind: 'usage-over',
    accountId: 'a',
    title: 'T',
    body: 'B',
    ...over,
  });

  it('sends once per cycle and re-arms when the cycle changes', async () => {
    const s = await setup();
    expect(await dispatchAlerts([event()], s.deps)).toEqual({ sent: 1, skipped: 0 });
    expect(await dispatchAlerts([event()], s.deps)).toEqual({ sent: 0, skipped: 1 });
    expect(await dispatchAlerts([event({ cycleKey: 'c2' })], s.deps)).toEqual({
      sent: 1,
      skipped: 0,
    });
    expect(s.sent).toHaveLength(2);
  });

  it('marks lower thresholds silently so they never fire later in the same cycle', async () => {
    const s = await setup();
    await dispatchAlerts([event({ alsoMarkFired: [{ ruleId: 'r|0.8', cycleKey: 'c1' }] })], s.deps);
    expect(await dispatchAlerts([event({ ruleId: 'r|0.8' })], s.deps)).toEqual({
      sent: 0,
      skipped: 1,
    });
  });

  it('clears re-armed firing records before checking whether an event already fired', async () => {
    const s = await setup();
    expect(await dispatchAlerts([event()], s.deps)).toEqual({ sent: 1, skipped: 0 });
    expect(await s.repos.alerts.hasFired('r|0.95', 'c1')).toBe(true);
    expect(
      await dispatchAlerts([event()], {
        ...s.deps,
        rearm: [{ ruleId: 'r|0.95', cycleKey: 'c1' }],
      }),
    ).toEqual({ sent: 1, skipped: 0 });
    expect(s.sent).toHaveLength(2);
  });

  it('does not consume the alert while notifications are not allowed, so it fires after permission is granted', async () => {
    const denied = await setup('denied');
    expect(await dispatchAlerts([event()], denied.deps)).toEqual({ sent: 0, skipped: 0 });
    expect(await denied.repos.alerts.hasFired('r|0.95', 'c1')).toBe(false);
    const granted = {
      ...denied.deps,
      notifier: { ...denied.deps.notifier, permission: async () => 'granted' as const },
    };
    expect((await dispatchAlerts([event()], granted)).sent).toBe(1);
  });

  it('keeps the alert pending if the OS rejects the notification', async () => {
    const s = await setup('granted', true);
    expect(await dispatchAlerts([event()], s.deps)).toEqual({ sent: 0, skipped: 0 });
    expect(await s.repos.alerts.hasFired('r|0.95', 'c1')).toBe(false);
  });

  it('reschedules timed notices every cycle without consuming them, and skips past ones', async () => {
    const s = await setup();
    const timed = event({
      kind: 'window-reset',
      ruleId: 'a|session|window-reset',
      at: NOW.getTime() + 60_000,
    });
    expect((await dispatchAlerts([timed], s.deps)).sent).toBe(1);
    expect((await dispatchAlerts([timed], s.deps)).sent).toBe(1);
    expect(await s.repos.alerts.hasFired(timed.ruleId, timed.cycleKey)).toBe(false);
    expect((await dispatchAlerts([{ ...timed, at: NOW.getTime() - 1 }], s.deps)).sent).toBe(0);
  });

  it('counts accepted schedules separately from deduplicated immediate events', async () => {
    const s = await setup();
    const permission = jest.spyOn(s.deps.notifier, 'permission');
    const timed = event({
      kind: 'window-reset',
      ruleId: 'a|session|window-reset',
      at: NOW.getTime() + 60_000,
    });
    expect(await dispatchAlerts([event(), timed], s.deps)).toEqual({ sent: 2, skipped: 0 });
    expect(await dispatchAlerts([event(), timed], s.deps)).toEqual({ sent: 1, skipped: 1 });
    expect(permission).toHaveBeenCalledTimes(2);
    expect(await s.repos.alerts.hasFired(timed.ruleId, timed.cycleKey)).toBe(false);
  });

  it('withdraws a still-desired schedule after permission is revoked', async () => {
    const s = await setup();
    const timed = event({
      kind: 'window-reset',
      ruleId: 'a|session|window-reset',
      at: NOW.getTime() + 60_000,
    });
    await dispatchAlerts([timed], s.deps);
    jest.spyOn(s.deps.notifier, 'permission').mockResolvedValue('denied');
    expect(await dispatchAlerts([timed], s.deps)).toEqual({ sent: 0, skipped: 0 });
    expect([...s.pending]).toEqual([]);
  });

  it('leaves all schedules untouched when manageSchedules is false, while deduplicating immediate alerts', async () => {
    const s = await setup();
    const timed = event({
      kind: 'window-reset',
      ruleId: 'a|session|window-reset',
      at: NOW.getTime() + 60_000,
    });
    await dispatchAlerts([timed], s.deps);
    const scheduled = jest.spyOn(s.deps.notifier, 'scheduled');
    const cancel = jest.spyOn(s.deps.notifier, 'cancel');
    const permission = jest.spyOn(s.deps.notifier, 'permission');
    const deps = { ...s.deps, manageSchedules: false };
    expect(await dispatchAlerts([], deps)).toEqual({ sent: 0, skipped: 0 });
    expect(await dispatchAlerts([timed], deps)).toEqual({ sent: 0, skipped: 0 });
    expect(permission).not.toHaveBeenCalled();

    const changed = { ...timed, at: NOW.getTime() + 120_000 };
    expect(await dispatchAlerts([event(), changed], deps)).toEqual({ sent: 1, skipped: 0 });
    expect(await dispatchAlerts([event(), changed], deps)).toEqual({ sent: 0, skipped: 1 });
    expect([...s.pending]).toEqual([timed.ruleId]);
    expect(s.sent.filter((e) => e.at !== undefined)).toEqual([timed]);
    expect(scheduled).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('withdraws a scheduled reset notice once no event asks for it', async () => {
    const s = await setup();
    const timed = (ruleId: string) =>
      event({ kind: 'window-reset', ruleId, at: NOW.getTime() + 60_000 });
    await dispatchAlerts([timed('a|session|window-reset'), timed('b|weekly|window-reset')], s.deps);
    expect([...s.pending].sort()).toEqual(['a|session|window-reset', 'b|weekly|window-reset']);
    // account b's window is no longer used up (or b was removed): only a's notice stays
    await dispatchAlerts([timed('a|session|window-reset')], s.deps);
    expect([...s.pending]).toEqual(['a|session|window-reset']);
    // alerts turned off: nothing is asked for, so nothing stays scheduled
    await dispatchAlerts([], s.deps);
    expect([...s.pending]).toEqual([]);
  });

  it('does nothing for an empty list without asking for permission', async () => {
    const s = await setup();
    const spy = jest.spyOn(s.deps.notifier, 'permission');
    expect(await dispatchAlerts([], s.deps)).toEqual({ sent: 0, skipped: 0 });
    expect(spy).not.toHaveBeenCalled();
  });

  it('dispatchOneOffAlert deduplicates via alert_state and leaves scheduled window-reset notices alone', async () => {
    const s = await setup();
    const timed = event({
      kind: 'window-reset',
      ruleId: 'a|session|window-reset',
      cycleKey: 'c-window',
      at: NOW.getTime() + 60_000,
    });
    await dispatchAlerts([timed], s.deps);
    expect([...s.pending]).toEqual(['a|session|window-reset']);

    const oneOff = event({
      kind: 'global-reset',
      ruleId: 'codex|global-reset',
      cycleKey: 'codex:global-reset:2026-10-06T09:00:00.000Z',
      title: 'Codex global reset occurred',
      body: 'A global reset happened 3h ago. Refresh to check your quota. (Source: codex.lunarwerx.com)',
    });
    expect(await dispatchOneOffAlert(oneOff, s.deps)).toEqual({ sent: 1, skipped: 0 });
    expect([...s.pending]).toEqual(['a|session|window-reset']);
    expect(await s.repos.alerts.hasFired(oneOff.ruleId, oneOff.cycleKey)).toBe(true);
    expect(await dispatchOneOffAlert(oneOff, s.deps)).toEqual({ sent: 0, skipped: 1 });
    expect(s.sent.filter((e) => e.ruleId === oneOff.ruleId)).toHaveLength(1);
  });

  it('dispatchOneOffAlert waits for permission and OS acceptance before recording a firing', async () => {
    const denied = await setup('denied');
    const oneOff = event({
      kind: 'global-reset',
      ruleId: 'codex|global-reset',
      cycleKey: 'reset-1',
    });
    expect(await dispatchOneOffAlert(oneOff, denied.deps)).toEqual({ sent: 0, skipped: 0 });
    expect(await denied.repos.alerts.hasFired(oneOff.ruleId, oneOff.cycleKey)).toBe(false);

    const failed = await setup('granted', true);
    expect(await dispatchOneOffAlert(oneOff, failed.deps)).toEqual({ sent: 0, skipped: 0 });
    expect(await failed.repos.alerts.hasFired(oneOff.ruleId, oneOff.cycleKey)).toBe(false);
  });
});
