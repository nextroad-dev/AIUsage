import { forecastBalanceBurn, forecastExhaustion } from '@/core/forecast';
import type { Meter } from '@/core/types';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const M = 60_000;
const H = 3_600_000;

const meter = (id: string, used: number, resetInH: number): Meter => ({
  id,
  label: id,
  kind: { type: 'percent', used },
  scope: { type: 'overall' },
  resetsAt: new Date(NOW + resetInH * H).toISOString(),
});

const measuredAt = (f: ReturnType<typeof forecastExhaustion>): number | undefined =>
  f?.kind === 'measured' ? f.at : undefined;

describe('forecastExhaustion', () => {
  it('gives a possible hint from the window start when there is no measured history', () => {
    // 5-hour window, 2h in, 60% used -> 30%/h -> the last 40% takes 80 minutes, before the reset
    const at = forecastExhaustion(meter('session', 60, 3), [], NOW);
    expect(at).toEqual({ kind: 'possible' });
  });

  it('uses recorded samples of the current cycle for windows of unknown length', () => {
    const points = [{ at: NOW - 2 * H, used: 0.2 }];
    // 20% -> 60% in 2h -> 20%/h -> 2h left, reset in 10h
    const at = forecastExhaustion(meter('custom', 60, 10), points, NOW);
    expect(at).toEqual({ kind: 'measured', at: NOW + 2 * H });
  });

  it('requires separate observations and uses their measured pace for an estimate', () => {
    const m = meter('session', 60, 3);
    expect(forecastExhaustion(m, [{ at: NOW, used: 0.6 }], NOW)).toEqual({
      kind: 'possible',
    });
    expect(forecastExhaustion(m, [{ at: NOW - H, used: 0.4 }], NOW)).toEqual({
      kind: 'measured',
      at: NOW + (80 / 60) * H,
    });
    expect(forecastExhaustion(m, [{ at: NOW - H, used: 0.6 }], NOW)).toBeUndefined();
  });

  it('says nothing when the window lasts until its reset or there is too little signal', () => {
    expect(forecastExhaustion(meter('session', 20, 3), [], NOW)).toBeUndefined();
    expect(forecastExhaustion(meter('custom', 60, 10), [], NOW)).toBeUndefined();
    expect(
      forecastExhaustion(meter('custom', 60, 10), [{ at: NOW - 5 * 60_000, used: 0.5 }], NOW),
    ).toBeUndefined();
    expect(forecastExhaustion(meter('session', 100, 3), [], NOW)).toBeUndefined();
  });

  it('uses a recent burst when it exhausts the window before the full-cycle pace', () => {
    // weekly window: the full-cycle pace would last until the reset, but the last hour was fast
    const at = forecastExhaustion(
      meter('weekly', 60, 48),
      [{ at: NOW - H, used: 0.5 }],
      NOW,
    );
    expect(at?.kind).toBe('measured');
    expect(Math.abs(measuredAt(at)! - (NOW + 4 * H))).toBeLessThan(1000);
  });

  it('uses the recent 2h horizon for 5-hour windows', () => {
    // session window started 2h ago; full-cycle pace would just reach the reset, recent burst is faster
    const at = forecastExhaustion(
      meter('session', 40, 3),
      [{ at: NOW - 30 * M, used: 0.2 }],
      NOW,
    );
    expect(at?.kind).toBe('measured');
    expect(Math.abs(measuredAt(at)! - (NOW + 1.5 * H))).toBeLessThan(1000);
  });

  it('keeps the full-cycle rate when it is higher than the recent pace', () => {
    const at = forecastExhaustion(
      meter('session', 60, 3),
      [{ at: NOW - 30 * M, used: 0.5 }],
      NOW,
    );
    expect(at?.kind).toBe('measured');
    expect(Math.abs(measuredAt(at)! - (NOW + (80 / 60) * H))).toBeLessThan(1000);
  });

  it('ignores recent samples that span less than 15 minutes or fall outside the recent window', () => {
    // 5 minutes of a burst is too little signal
    expect(
      forecastExhaustion(meter('weekly', 60, 48), [{ at: NOW - 5 * M, used: 0.5 }], NOW),
    ).toBeUndefined();
    // a 25-hour-old burst is outside the weekly window's 24-hour recent horizon
    expect(
      forecastExhaustion(meter('weekly', 60, 48), [{ at: NOW - 25 * H, used: 0.1 }], NOW),
    ).toBeUndefined();
  });
});

describe('forecastBalanceBurn', () => {
  const NOW_LOCAL = new Date(2026, 9, 6, 12, 0, 0).getTime();
  const balance = (value: number, unit = 'USD'): Meter => ({
    id: 'credits',
    label: 'Credits',
    kind: { type: 'balance', value, unit },
    scope: { type: 'overall' },
  });
  const spend = (used: number, limit?: number): Meter => ({
    id: 'spend',
    label: 'Spend',
    kind: { type: 'amount', used, limit, unit: 'USD' },
    scope: { type: 'overall' },
  });
  const at = (hoursAgo: number) => NOW_LOCAL - hoursAgo * H;

  it('counts balance decreases, ignores top-ups, and splits today from the daily average', () => {
    const s = forecastBalanceBurn(
      balance(25),
      [
        { at: at(24), value: 20 },
        { at: at(18), value: 18 }, // yesterday: 2 spent
        { at: at(6), value: 16 }, // today: 2 spent
        { at: at(4), value: 30 }, // top-up, ignored
        { at: at(2), value: 27 }, // today: 3 spent
      ],
      NOW_LOCAL,
    );
    expect(s?.todayBurn).toBeCloseTo(7);
    expect(s?.dailyAvg).toBeCloseTo(9); // 2 + 2 + 3 + 2 over 24h
    expect(s?.daysLeft).toBeCloseTo(25 / 9);
    expect(s?.unit).toBe('USD');
  });

  it('does not compute an average or days left from a short span', () => {
    const s = forecastBalanceBurn(balance(10), [{ at: at(2), value: 12 }], NOW_LOCAL);
    expect(s).toEqual({ todayBurn: 2, unit: 'USD' });
  });

  it('floors the average span at one day so a partial day is not extrapolated', () => {
    const s = forecastBalanceBurn(balance(10), [{ at: at(12), value: 20 }], NOW_LOCAL);
    expect(s?.dailyAvg).toBeCloseTo(10);
    expect(s?.daysLeft).toBeCloseTo(1);
  });

  it('omits todayBurn when nothing was spent today but keeps the trailing average', () => {
    const s = forecastBalanceBurn(
      balance(20),
      [
        { at: at(24), value: 30 },
        { at: at(18), value: 20 },
      ],
      NOW_LOCAL,
    );
    expect(s).toEqual({ dailyAvg: 10, daysLeft: 2, unit: 'USD' });
  });

  it('omits days left for an empty balance or an implausibly long runway', () => {
    expect(forecastBalanceBurn(balance(0), [{ at: at(24), value: 10 }], NOW_LOCAL)).toEqual({
      todayBurn: 10,
      dailyAvg: 10,
      unit: 'USD',
    });
    expect(forecastBalanceBurn(balance(10_000), [{ at: at(24), value: 10_010 }], NOW_LOCAL)).toEqual(
      { todayBurn: 10, dailyAvg: 10, unit: 'USD' },
    );
  });

  it('uses positive deltas for unlimited spend meters and ignores reset drops', () => {
    const s = forecastBalanceBurn(
      spend(10),
      [
        { at: at(24), value: 1 },
        { at: at(20), value: 0 }, // reset drop, ignored
        { at: at(18), value: 3 }, // yesterday: 3 spent
        { at: at(6), value: 5 }, // today: 2 spent
        { at: at(2), value: 8 }, // today: 3 spent
      ],
      NOW_LOCAL,
    );
    expect(s?.todayBurn).toBeCloseTo(7);
    expect(s?.dailyAvg).toBeCloseTo(10);
    expect(s?.daysLeft).toBeUndefined();
    expect(s?.unit).toBe('USD');
  });

  it('returns undefined without a meaningful burn and for other meter kinds', () => {
    expect(forecastBalanceBurn(balance(10), [{ at: at(24), value: 5 }], NOW_LOCAL)).toBeUndefined();
    expect(forecastBalanceBurn(balance(10), [{ at: at(24), value: 10 }], NOW_LOCAL)).toBeUndefined();
    expect(forecastBalanceBurn(balance(10), [], NOW_LOCAL)).toBeUndefined();
    expect(forecastBalanceBurn(spend(5, 20), [{ at: at(24), value: 1 }], NOW_LOCAL)).toBeUndefined();
    expect(
      forecastBalanceBurn(
        {
          id: 'session',
          label: 'Session',
          kind: { type: 'percent', used: 40 },
          scope: { type: 'overall' },
        },
        [{ at: at(24), value: 10 }],
        NOW_LOCAL,
      ),
    ).toBeUndefined();
  });
});
