import { Platform } from 'react-native';

import type { Meter } from '@/core/types';
import type { AccountView } from '@/data/summary';
import { createTranslator } from '@/i18n';
import { syncWidget, widgetProps, widgetTimeline } from '@/widgets/sync';

const mockUpdateWidget = jest.fn();
const mockAndroidWidgetNativeModule = jest.fn();

jest.mock('../../../modules/usage-android-widget', () => ({
  androidWidgetNativeModule: () => mockAndroidWidgetNativeModule(),
}));

const NOW = Date.parse('2026-10-06T12:00:00Z');
const H = 3_600_000;

const pct = (id: string, used: number, resetInH?: number): Meter => ({
  id,
  label: id === 'weekly' ? 'Weekly' : '5-hour window',
  kind: { type: 'percent', used },
  scope: { type: 'overall' },
  resetsAt: resetInH === undefined ? undefined : new Date(NOW + resetInH * H).toISOString(),
});

const view = (id: string, meters: Meter[], extra: Partial<AccountView> = {}): AccountView => ({
  account: {
    id,
    providerId: 'codex',
    label: id,
    authMethod: 'oauthPkce',
    sortOrder: 0,
    createdAt: 1,
  },
  snapshot: {
    providerId: 'codex',
    accountId: id,
    fetchedAt: new Date(NOW).toISOString(),
    meters,
    status: { type: 'ok' },
  },
  health: null,
  source: 'auto',
  ...extra,
});

describe('widget data', () => {
  it('lists accounts in attention order with their tightest windows first', () => {
    const p = widgetProps(
      [view('calm', [pct('weekly', 10)]), view('busy', [pct('weekly', 30), pct('session', 90, 2)])],
      NOW,
    );
    expect(p.dueLabel).toBe('Due');
    expect(p.accounts.map((a) => a.name)).toEqual(['busy', 'calm']);
    expect(p.accounts[0].meters.map((m) => [m.short, m.used])).toEqual([
      ['5h', 0.9],
      ['Week', 0.3],
    ]);
    expect(p.accounts[0]).toMatchObject({
      observedAt: NOW,
      freshness: 'fresh',
      staleAt: NOW + 6 * H + 1,
      lastReadText: expect.stringMatching(/^Read \d{1,2}\/\d{1,2} \d{2}:\d{2}$/),
      freshnessText: '',
    });
  });

  it('leaves paused accounts out of the widget', () => {
    const paused = { ...view('paused', [pct('weekly', 90)]), paused: true };
    const p = widgetProps([paused, view('active', [pct('weekly', 10)])], NOW);
    expect(p.accounts.map((a) => a.name)).toEqual(['active']);
  });

  it('keeps last confirmed usage and marks due once a reset has passed', () => {
    const p = widgetProps([view('stale', [pct('session', 90, -1), pct('weekly', 30, 5)])], NOW);
    const meters = p.accounts[0].meters;
    expect(meters[0]).toMatchObject({ short: '5h', used: 0.9, due: true });
    expect(meters[0].resetsAt).toBeUndefined();
    expect(meters[1]).toMatchObject({ short: 'Week', used: 0.3 });
    expect(meters[1].due).toBeUndefined();
    expect(meters[1].resetsAt).toBe(NOW + 5 * H);

    const zh = widgetProps([view('stale', [pct('session', 90, -1)])], NOW, createTranslator('zh'));
    expect(zh.dueLabel).toBe('待重置');
    expect(zh.accounts[0].meters[0]).toMatchObject({ used: 0.9, due: true });
  });

  it('keeps each old/failed observation when another account refreshes successfully', () => {
    const old = view('old', [pct('weekly', 70)], {
      health: { accountId: 'old', failures: 0, statusType: 'ok', lastSuccessAt: NOW },
    });
    old.snapshot!.fetchedAt = new Date(NOW - 7 * H).toISOString();
    const failed = view('failed', [pct('session', 90, -1)], {
      health: {
        accountId: 'failed',
        failures: 1,
        statusType: 'error',
        lastAttemptAt: NOW,
        lastSuccessAt: NOW - H,
      },
    });
    failed.snapshot!.fetchedAt = new Date(NOW - H).toISOString();
    const success = view('success', [pct('weekly', 20)]);
    const before = widgetProps([old, failed, success], NOW);

    success.snapshot!.fetchedAt = new Date(NOW + 2 * H).toISOString();
    const after = widgetProps([old, failed, success], NOW + 2 * H);
    for (const name of ['old', 'failed']) {
      const previous = before.accounts.find((a) => a.name === name)!;
      expect(after.accounts.find((a) => a.name === name)).toEqual(previous);
    }
    expect(after.accounts.find((a) => a.name === 'old')).toMatchObject({
      observedAt: NOW - 7 * H,
      freshness: 'stale',
      freshnessText: 'Old data',
      meters: [{ used: 0.7 }],
    });
    expect(after.accounts.find((a) => a.name === 'failed')).toMatchObject({
      observedAt: NOW - H,
      freshness: 'failed',
      freshnessText: 'Refresh failed',
      meters: [{ used: 0.9, due: true }],
    });
    expect(after.accounts.find((a) => a.name === 'success')).toMatchObject({
      observedAt: NOW + 2 * H,
      freshness: 'fresh',
    });
  });

  it('does not invent an observation time for a snapshot with an invalid date', () => {
    const unknown = view('unknown', [pct('weekly', 60)]);
    unknown.snapshot!.fetchedAt = 'invalid';
    const account = widgetProps([unknown], NOW).accounts[0];
    expect(account).toMatchObject({
      freshness: 'missing',
      freshnessText: 'Read time unknown',
      lastReadText: '',
      meters: [{ used: 0.6 }],
    });
    expect(account.observedAt).toBeUndefined();
    expect(account.staleAt).toBeUndefined();
  });

  it('adds a timeline entry at each reset without fabricating fresh 0%', () => {
    const entries = widgetTimeline(
      [view('busy', [pct('session', 90, 2), pct('weekly', 30, 50)])],
      NOW,
    );
    expect(entries.map((e) => e.date.getTime())).toEqual([
      NOW,
      NOW + 2 * H,
      NOW + 6 * H + 1,
      NOW + 50 * H,
    ]);
    expect(entries[0].props.accounts[0].meters.every((m) => !m.due)).toBe(true);

    const afterFirst = entries[1].props.accounts[0].meters;
    expect(afterFirst.find((m) => m.short === '5h')).toMatchObject({ used: 0.9, due: true });
    expect(afterFirst.find((m) => m.short === '5h')?.resetsAt).toBeUndefined();
    expect(afterFirst.find((m) => m.short === 'Week')).toMatchObject({ used: 0.3 });
    expect(afterFirst.find((m) => m.short === 'Week')?.due).toBeUndefined();

    expect(entries[2].props.accounts[0]).toMatchObject({
      freshness: 'stale',
      freshnessText: 'Old data',
      observedAt: NOW,
    });

    const afterBoth = entries[3].props.accounts[0].meters;
    expect(afterBoth.find((m) => m.short === '5h')).toMatchObject({ used: 0.9, due: true });
    expect(afterBoth.find((m) => m.short === 'Week')).toMatchObject({ used: 0.3, due: true });
    expect(entries.every((e) => e.props.accounts[0].observedAt === NOW)).toBe(true);
  });

  it('marks stale just after six hours and deduplicates a simultaneous reset boundary', () => {
    const meter = { ...pct('session', 90), resetsAt: new Date(NOW + H + 1).toISOString() };
    const account = view('busy', [meter]);
    account.snapshot!.fetchedAt = new Date(NOW - 5 * H).toISOString();
    expect(widgetProps([account], NOW + H).accounts[0].freshness).toBe('fresh');
    const entries = widgetTimeline([account], NOW);
    expect(entries.map((e) => e.date.getTime())).toEqual([NOW, NOW + H + 1]);
    expect(entries[1].props.accounts[0]).toMatchObject({
      observedAt: NOW - 5 * H,
      freshness: 'stale',
      meters: [{ used: 0.9, due: true }],
    });
    expect(widgetTimeline([account], NOW + H + 1).map((e) => e.date.getTime())).toEqual([
      NOW + H + 1,
    ]);
  });

  it('keeps every shown account age boundary alongside all six meter resets', () => {
    const accounts = [1, 2, 3].map((hoursOld) => {
      const account = view(`account-${hoursOld}`, [
        pct('session', 90, hoursOld / 10),
        pct('weekly', 30, hoursOld / 10 + 0.05),
      ]);
      account.snapshot!.fetchedAt = new Date(NOW - hoursOld * H).toISOString();
      return account;
    });
    const entries = widgetTimeline(accounts, NOW);
    expect(entries).toHaveLength(10);
    for (const hoursOld of [1, 2, 3]) {
      const at = NOW + (6 - hoursOld) * H + 1;
      expect(entries.find((e) => e.date.getTime() === at)?.props.accounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: `account-${hoursOld}`,
            observedAt: NOW - hoursOld * H,
            freshness: 'stale',
          }),
        ]),
      );
    }
  });
});

describe('syncWidget on Android', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateWidget.mockReset();
    mockAndroidWidgetNativeModule.mockReset();
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
  });

  it('pushes a valid JSON payload to the Android widget module', async () => {
    mockUpdateWidget.mockResolvedValue(true);
    mockAndroidWidgetNativeModule.mockReturnValue({
      updateWidget: mockUpdateWidget,
      clearWidget: jest.fn(),
    });

    await syncWidget([view('busy', [pct('session', 90, 2), pct('weekly', 30)])], new Date(NOW));

    expect(mockUpdateWidget).toHaveBeenCalledTimes(1);
    const serialized = mockUpdateWidget.mock.calls[0][0] as string;
    expect(typeof serialized).toBe('string');
    expect(JSON.parse(serialized)).toMatchObject({
      version: 1,
      updatedAt: NOW,
      refreshLabel: 'Refresh',
      emptyText: 'Open AI Usage to add an account.',
      resetsLabel: 'Resets',
      dueLabel: 'Due',
      accounts: [
        {
          name: 'busy',
          meters: [
            { short: '5h', used: 0.9, pctText: '90%', level: 'bad' },
            { short: 'Week', used: 0.3, pctText: '30%', level: 'good' },
          ],
        },
      ],
    });
  });

  it('safely no-ops when the Android widget module is unavailable', async () => {
    mockAndroidWidgetNativeModule.mockReturnValue(null);
    await expect(
      syncWidget([view('active', [pct('weekly', 10)])], new Date(NOW)),
    ).resolves.toBeUndefined();
    expect(mockUpdateWidget).not.toHaveBeenCalled();
  });

  it('never throws when the Android module fails to update', async () => {
    mockAndroidWidgetNativeModule.mockReturnValue({
      updateWidget: jest.fn(async () => {
        throw new Error('native failure');
      }),
      clearWidget: jest.fn(),
    });
    await expect(
      syncWidget([view('active', [pct('weekly', 10)])], new Date(NOW)),
    ).resolves.toBeUndefined();
  });
});
