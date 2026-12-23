import type { Meter } from '@/core/types';
import type { AccountView } from '@/data/summary';
import { createTranslator } from '@/i18n';
import { buildAndroidWidgetPayload } from '@/widgets/android-payload';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const H = 3_600_000;
const M = 60_000;

const LABELS: Record<string, string> = {
  session: '5-hour window',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

const pct = (id: string, used: number, resetInMs?: number): Meter => ({
  id,
  label: LABELS[id] ?? id,
  kind: { type: 'percent', used },
  scope: { type: 'overall' },
  resetsAt: resetInMs === undefined ? undefined : new Date(NOW + resetInMs).toISOString(),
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

describe('buildAndroidWidgetPayload', () => {
  it('builds a JSON-serializable payload ranked by attention', () => {
    const payload = buildAndroidWidgetPayload(
      [
        view('calm', [pct('weekly', 10)]),
        view('busy', [pct('weekly', 30), pct('session', 90, 2 * H + 15 * M)]),
      ],
      new Date(NOW),
    );

    const json = JSON.parse(JSON.stringify(payload));
    expect(json).toEqual({
      version: 1,
      updatedAt: NOW,
      refreshLabel: 'Refresh',
      emptyText: 'Open AI Usage to add an account.',
      resetsLabel: 'Resets',
      dueLabel: 'Due',
      staleLabel: 'Old data',
      failedLabel: 'Refresh failed',
      accounts: [
        {
          name: 'busy',
          observedAt: NOW,
          freshness: 'fresh',
          staleAt: NOW + 6 * H + 1,
          lastReadText: expect.stringMatching(/^Read \d{1,2}\/\d{1,2} \d{2}:\d{2}$/),
          freshnessText: '',
          meters: [
            {
              label: '5-hour window',
              short: '5h',
              used: 0.9,
              pctText: '90%',
              level: 'bad',
              resetsAt: NOW + 2 * H + 15 * M,
              resetText: '2h15m',
            },
            {
              label: 'Weekly',
              short: 'Week',
              used: 0.3,
              pctText: '30%',
              level: 'good',
              resetText: '',
            },
          ],
        },
        {
          name: 'calm',
          observedAt: NOW,
          freshness: 'fresh',
          staleAt: NOW + 6 * H + 1,
          lastReadText: expect.stringMatching(/^Read \d{1,2}\/\d{1,2} \d{2}:\d{2}$/),
          freshnessText: '',
          meters: [
            {
              label: 'Weekly',
              short: 'Week',
              used: 0.1,
              pctText: '10%',
              level: 'good',
              resetText: '',
            },
          ],
        },
      ],
    });
    // A meter without an upcoming reset omits resetsAt rather than serializing null/undefined.
    expect(Object.keys(json.accounts[1].meters[0])).not.toContain('resetsAt');
  });

  it('caps the payload at three accounts and the two tightest windows', () => {
    const payload = buildAndroidWidgetPayload(
      [
        view('one', [pct('session', 10), pct('weekly', 90), pct('monthly', 50)]),
        view('two', [pct('session', 20)]),
        view('three', [pct('session', 30)]),
        view('four', [pct('session', 95)]),
      ],
      new Date(NOW),
    );
    expect(payload.accounts.map((a) => a.name)).toEqual(['four', 'one', 'three']);
    expect(payload.accounts[1].meters.map((m) => m.short)).toEqual(['Week', 'Month']);
  });

  it('classifies usage levels at the shared thresholds and treats balances as unknown', () => {
    const meterAt = (used: number) =>
      buildAndroidWidgetPayload([view('a', [pct('session', used)])], new Date(NOW)).accounts[0]
        .meters[0];

    expect(meterAt(59)).toMatchObject({ level: 'good', pctText: '59%' });
    expect(meterAt(60)).toMatchObject({ level: 'warn', pctText: '60%' });
    expect(meterAt(84)).toMatchObject({ level: 'warn', pctText: '84%' });
    expect(meterAt(85)).toMatchObject({ level: 'bad', pctText: '85%' });

    const balance = view('credits', [
      {
        id: 'credits',
        label: 'Credits balance',
        kind: { type: 'balance', value: 4, unit: 'USD' },
        scope: { type: 'overall' },
      },
    ]);
    const unknown = buildAndroidWidgetPayload([balance], new Date(NOW)).accounts[0].meters[0];
    expect(unknown).toMatchObject({
      used: -1,
      pctText: '—',
      level: 'unknown',
      resetText: '',
    });
    expect(unknown.resetsAt).toBeUndefined();
  });

  it('leaves paused and non-automatic accounts out of the widget', () => {
    const payload = buildAndroidWidgetPayload(
      [
        view('paused', [pct('weekly', 95)], { paused: true }),
        view('manual', [pct('weekly', 90)], { source: 'legacy' }),
        view('active', [pct('weekly', 10)]),
      ],
      new Date(NOW),
    );
    expect(payload.accounts.map((a) => a.name)).toEqual(['active']);
  });

  it('has a localized empty state when nothing is shown', () => {
    const empty = buildAndroidWidgetPayload([], new Date(NOW));
    expect(empty.accounts).toEqual([]);
    expect(empty.emptyText).toBe('Open AI Usage to add an account.');
    expect(empty.resetsLabel).toBe('Resets');
    expect(empty.dueLabel).toBe('Due');
    expect(empty.refreshLabel).toBe('Refresh');

    const pausedOnly = buildAndroidWidgetPayload(
      [view('paused', [pct('weekly', 50)], { paused: true })],
      new Date(NOW),
    );
    expect(pausedOnly.accounts).toEqual([]);
    expect(pausedOnly.emptyText).toBe('Open AI Usage to add an account.');
  });

  it('keeps the last confirmed usage and marks due once a reset has passed', () => {
    const payload = buildAndroidWidgetPayload(
      [view('stale', [pct('session', 90, -H)])],
      new Date(NOW),
    );
    const meter = payload.accounts[0].meters[0];
    expect(meter).toMatchObject({
      used: 0.9,
      pctText: '90%',
      level: 'bad',
      due: true,
      resetText: 'Due',
    });
    expect(meter.resetsAt).toBeUndefined();

    // The payload was built before the reset but rendered after it passed (offline delay).
    const delayed = buildAndroidWidgetPayload(
      [view('stale', [pct('session', 90, 2 * H)])],
      new Date(NOW + 3 * H),
    );
    expect(delayed.accounts[0].meters[0]).toMatchObject({
      used: 0.9,
      pctText: '90%',
      level: 'bad',
      due: true,
      resetText: 'Due',
    });
    expect(delayed.accounts[0].meters[0].resetsAt).toBeUndefined();
  });

  it('uses per-account sample times rather than the build time or another account success', () => {
    const old = view('old', [pct('weekly', 70)], {
      health: { accountId: 'old', failures: 0, statusType: 'ok', lastSuccessAt: NOW },
    });
    old.snapshot!.fetchedAt = new Date(NOW - 7 * H).toISOString();
    const failed = view('failed', [pct('session', 90, -H)], {
      health: {
        accountId: 'failed',
        failures: 1,
        statusType: 'authExpired',
        lastAttemptAt: NOW,
        lastSuccessAt: NOW - H,
      },
    });
    failed.snapshot!.fetchedAt = new Date(NOW - H).toISOString();
    const success = view('success', [pct('weekly', 20)]);
    success.snapshot!.fetchedAt = new Date(NOW + H).toISOString();
    const payload = buildAndroidWidgetPayload([old, failed, success], new Date(NOW + H));
    expect(payload.version).toBe(1);
    expect(payload.updatedAt).toBe(NOW + H);
    expect(payload.accounts.find((a) => a.name === 'old')).toMatchObject({
      observedAt: NOW - 7 * H,
      freshness: 'stale',
      freshnessText: 'Old data',
      meters: [{ used: 0.7, pctText: '70%' }],
    });
    expect(payload.accounts.find((a) => a.name === 'failed')).toMatchObject({
      observedAt: NOW - H,
      freshness: 'failed',
      freshnessText: 'Refresh failed',
      meters: [{ used: 0.9, pctText: '90%', due: true, resetText: 'Due' }],
    });
    expect(payload.accounts.find((a) => a.name === 'success')).toMatchObject({
      observedAt: NOW + H,
      freshness: 'fresh',
    });
    const rebuilt = buildAndroidWidgetPayload([old, failed, success], new Date(NOW + 2 * H));
    expect(rebuilt.updatedAt).toBe(NOW + 2 * H);
    expect(rebuilt.accounts).toEqual(payload.accounts);
  });

  it('bakes observation and warning copy through the supplied translator', () => {
    const t = jest.fn((key: string, params?: Record<string, string | number>) => {
      if (key === 'Read {time}') return `读取于 ${params?.time}`;
      if (key === 'Old data') return '旧数据';
      if (key === 'Refresh failed') return '刷新失败';
      if (key === 'Read time unknown') return '读取时间未知';
      return key;
    });
    const old = view('old', [pct('weekly', 70)]);
    old.snapshot!.fetchedAt = new Date(NOW - 7 * H).toISOString();
    const payload = buildAndroidWidgetPayload([old], new Date(NOW), t);
    expect(payload.staleLabel).toBe('旧数据');
    expect(payload.failedLabel).toBe('刷新失败');
    expect(payload.accounts[0]).toMatchObject({
      freshnessText: '旧数据',
      lastReadText: expect.stringMatching(/^读取于 /),
    });
    expect(t).toHaveBeenCalledWith('Read {time}', { time: expect.any(String) });
  });

  it('formats labels and countdowns for the Chinese locale', () => {
    const t = createTranslator('zh');
    const payload = buildAndroidWidgetPayload(
      [view('账号', [pct('session', 72, 2 * H + 15 * M), pct('weekly', 30, 2 * 24 * H + 3 * H)])],
      new Date(NOW),
      t,
    );

    expect(payload.refreshLabel).toBe('刷新');
    expect(payload.emptyText).toBe('打开 AI Usage 添加账号。');
    expect(payload.resetsLabel).toBe('重置');
    expect(payload.dueLabel).toBe('待重置');
    expect(payload.accounts[0].meters[0]).toMatchObject({
      label: '5 小时窗口',
      short: '5小时',
      used: 0.72,
      pctText: '72%',
      level: 'warn',
      resetText: '2小时15分',
    });
    expect(payload.accounts[0].meters[1]).toMatchObject({
      label: '每周',
      short: '周',
      used: 0.3,
      pctText: '30%',
      level: 'good',
      resetText: '2天3小时',
    });

    const modelScoped: Meter = {
      id: 'session',
      label: '5-hour window',
      kind: { type: 'percent', used: 20 },
      scope: { type: 'model', name: 'gpt-5' },
    };
    const modelPayload = buildAndroidWidgetPayload(
      [view('model', [modelScoped])],
      new Date(NOW),
      t,
    );
    expect(modelPayload.accounts[0].meters[0].label).toBe('5 小时窗口（gpt-5）');

    const expired = buildAndroidWidgetPayload(
      [view('过期', [pct('session', 90, -H)])],
      new Date(NOW),
      t,
    ).accounts[0].meters[0];
    expect(expired).toMatchObject({
      used: 0.9,
      pctText: '90%',
      level: 'bad',
      due: true,
      resetText: '待重置',
    });
    expect(expired.resetsAt).toBeUndefined();
  });
});
