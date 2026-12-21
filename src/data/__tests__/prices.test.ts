import {
  DEFAULT_CURRENCY_DISPLAY,
  clearManualRenewals,
  clearPausedAccounts,
  clearPrices,
  convertCurrencyTotals,
  formatRenewalInput,
  getCurrencyDisplay,
  getManualRenewals,
  getPausedAccounts,
  getPrices,
  monthlyEquivalent,
  parseRenewalInput,
  setAccountPaused,
  setCurrencyDisplay,
  setManualRenewal,
  setPrice,
  type Price,
} from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos, type Repos } from '@/db/repos';
import { memoryDriver } from '@/test-utils/sqlite';

async function setup(): Promise<Repos> {
  const db = memoryDriver();
  await migrate(db);
  return createRepos(db);
}

describe('prices', () => {
  it('keeps old amount/currency prices and reads billing cycles', async () => {
    const repos = await setup();
    await repos.settings.setJson('prices', {
      old: { amount: 20, currency: 'USD' },
      yearly: { amount: 120, currency: 'USD', cycle: 'yearly' },
      monthly: { amount: 10, currency: 'CNY', cycle: 'monthly' },
      invalidCycle: { amount: 15, currency: 'USD', cycle: 'weekly' },
      bad: { amount: 0, currency: 'USD' },
      other: { amount: 5, currency: 'EUR' },
    });
    expect(await getPrices(repos)).toEqual({
      old: { amount: 20, currency: 'USD' },
      yearly: { amount: 120, currency: 'USD', cycle: 'yearly' },
      monthly: { amount: 10, currency: 'CNY', cycle: 'monthly' },
      invalidCycle: { amount: 15, currency: 'USD' },
    });
  });

  it('converts a price to its monthly equivalent', () => {
    expect(monthlyEquivalent({ amount: 20, currency: 'USD' })).toBe(20);
    expect(monthlyEquivalent({ amount: 20, currency: 'USD', cycle: 'monthly' })).toBe(20);
    expect(monthlyEquivalent({ amount: 120, currency: 'USD', cycle: 'yearly' })).toBe(10);
    expect(monthlyEquivalent({ amount: 99, currency: 'CNY', cycle: 'yearly' })).toBe(8.25);
  });

  it('sets, changes and clears prices per account', async () => {
    const repos = await setup();
    const yearly: Price = { amount: 240, currency: 'USD', cycle: 'yearly' };
    await setPrice(repos, 'a', yearly);
    await setPrice(repos, 'b', { amount: 30, currency: 'CNY' });
    expect(await getPrices(repos)).toEqual({
      a: yearly,
      b: { amount: 30, currency: 'CNY' },
    });
    await setPrice(repos, 'a', null);
    expect(await getPrices(repos)).toEqual({ b: { amount: 30, currency: 'CNY' } });
    await setPrice(repos, 'b', { amount: 0, currency: 'USD' });
    expect(await getPrices(repos)).toEqual({});
    await setPrice(repos, 'c', { amount: 10, currency: 'USD' });
    await clearPrices(repos);
    expect(await getPrices(repos)).toEqual({});
  });
});

describe('manual renewal dates', () => {
  it('parses strict real calendar dates as noon UTC', () => {
    expect(parseRenewalInput('2026-11-01')).toBe('2026-11-01T12:00:00.000Z');
    expect(parseRenewalInput(' 2024-02-29 ')).toBe('2024-02-29T12:00:00.000Z');
    expect(parseRenewalInput('2026-12-31')).toBe('2026-12-31T12:00:00.000Z');
    for (const bad of [
      '',
      '2026-11-1',
      '2026-1-01',
      '2026/11/01',
      '2026-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      'not a date',
    ]) {
      expect(parseRenewalInput(bad)).toBeNull();
    }
  });

  it('formats stored ISO dates as YYYY-MM-DD', () => {
    expect(formatRenewalInput('2026-11-01T12:00:00.000Z')).toBe('2026-11-01');
    expect(formatRenewalInput('2026-02-03T00:00:00.000Z')).toBe('2026-02-03');
    expect(formatRenewalInput()).toBe('');
    expect(formatRenewalInput('not a date')).toBe('');
  });

  it('persists, updates and clears renewals per account', async () => {
    const repos = await setup();
    await setManualRenewal(repos, 'a', '2026-11-01T12:00:00.000Z');
    await setManualRenewal(repos, 'b', '2026-12-15T12:00:00.000Z');
    expect(await getManualRenewals(repos)).toEqual({
      a: '2026-11-01T12:00:00.000Z',
      b: '2026-12-15T12:00:00.000Z',
    });
    await setManualRenewal(repos, 'a', null);
    expect(await getManualRenewals(repos)).toEqual({ b: '2026-12-15T12:00:00.000Z' });
    await clearManualRenewals(repos);
    expect(await getManualRenewals(repos)).toEqual({});
  });

  it('ignores malformed stored renewal entries', async () => {
    const repos = await setup();
    await repos.settings.setJson('manual-renewals', {
      ok: '2026-11-01T12:00:00.000Z',
      bad: 'nope',
      num: 42,
    });
    expect(await getManualRenewals(repos)).toEqual({ ok: '2026-11-01T12:00:00.000Z' });
  });
});

describe('currency display preferences', () => {
  it('defaults to no conversion and a 7.2 rate', async () => {
    const repos = await setup();
    expect(DEFAULT_CURRENCY_DISPLAY).toEqual({ displayCurrency: 'none', usdToCny: 7.2 });
    expect(await getCurrencyDisplay(repos)).toEqual(DEFAULT_CURRENCY_DISPLAY);
  });

  it('merges partial updates, persists them and falls back on invalid values', async () => {
    const repos = await setup();
    expect(await setCurrencyDisplay(repos, { displayCurrency: 'CNY' })).toEqual({
      displayCurrency: 'CNY',
      usdToCny: 7.2,
    });
    expect(await setCurrencyDisplay(repos, { usdToCny: 7.5 })).toEqual({
      displayCurrency: 'CNY',
      usdToCny: 7.5,
    });
    expect(await getCurrencyDisplay(repos)).toEqual({ displayCurrency: 'CNY', usdToCny: 7.5 });
    expect(await setCurrencyDisplay(repos, { usdToCny: 0 })).toEqual({
      displayCurrency: 'CNY',
      usdToCny: 7.5,
    });
    expect(
      await setCurrencyDisplay(repos, { displayCurrency: 'EUR' as never, usdToCny: 1200 }),
    ).toEqual({ displayCurrency: 'CNY', usdToCny: 7.5 });
  });

  it('sanitizes malformed stored preferences', async () => {
    const repos = await setup();
    await repos.settings.setJson('currency-display', { displayCurrency: 'GBP', usdToCny: -1 });
    expect(await getCurrencyDisplay(repos)).toEqual(DEFAULT_CURRENCY_DISPLAY);
  });

  describe('convertCurrencyTotals', () => {
    const prefs = (displayCurrency: 'none' | 'USD' | 'CNY', usdToCny = 7.2) => ({
      displayCurrency,
      usdToCny,
    });

    it('returns undefined when conversion is off or a single currency already matches', () => {
      expect(convertCurrencyTotals({ USD: 10 }, prefs('none'))).toBeUndefined();
      expect(convertCurrencyTotals({ USD: 10, CNY: 20 }, prefs('none'))).toBeUndefined();
      expect(convertCurrencyTotals({}, prefs('USD'))).toBeUndefined();
      expect(convertCurrencyTotals({ USD: 10 }, prefs('USD'))).toBeUndefined();
      expect(convertCurrencyTotals({ CNY: 72 }, prefs('CNY'))).toBeUndefined();
    });

    it('converts a single foreign currency or a mixed total into the display currency', () => {
      expect(convertCurrencyTotals({ CNY: 72 }, prefs('USD'))).toEqual({
        amount: 10,
        currency: 'USD',
      });
      expect(convertCurrencyTotals({ USD: 10 }, prefs('CNY'))).toEqual({
        amount: 72,
        currency: 'CNY',
      });
      expect(convertCurrencyTotals({ USD: 10, CNY: 72 }, prefs('USD'))).toEqual({
        amount: 20,
        currency: 'USD',
      });
      expect(convertCurrencyTotals({ USD: 10, CNY: 72 }, prefs('CNY'))).toEqual({
        amount: 144,
        currency: 'CNY',
      });
      expect(convertCurrencyTotals({ USD: 10, CNY: 72 }, prefs('USD', 8))).toEqual({
        amount: 19,
        currency: 'USD',
      });
    });

    it('refuses unknown currencies or an invalid conversion rate', () => {
      expect(convertCurrencyTotals({ USD: 10, EUR: 5 }, prefs('CNY'))).toBeUndefined();
      expect(convertCurrencyTotals({ EUR: 5 }, prefs('USD'))).toBeUndefined();
      expect(convertCurrencyTotals({ USD: 10 }, prefs('CNY', 0))).toBeUndefined();
      expect(convertCurrencyTotals({ USD: 10 }, prefs('CNY', NaN))).toBeUndefined();
    });
  });
});

describe('paused accounts', () => {
  it('adds, removes, lists and clears paused account ids', async () => {
    const repos = await setup();
    expect(await getPausedAccounts(repos)).toEqual(new Set());
    await setAccountPaused(repos, 'a', true);
    await setAccountPaused(repos, 'b', true);
    await setAccountPaused(repos, 'a', true);
    expect(await getPausedAccounts(repos)).toEqual(new Set(['a', 'b']));
    await setAccountPaused(repos, 'a', false);
    expect(await getPausedAccounts(repos)).toEqual(new Set(['b']));
    await clearPausedAccounts(repos);
    expect(await getPausedAccounts(repos)).toEqual(new Set());
  });

  it('tolerates a malformed stored list', async () => {
    const repos = await setup();
    await repos.settings.setJson('paused-accounts', 'oops');
    expect(await getPausedAccounts(repos)).toEqual(new Set());
    await repos.settings.setJson('paused-accounts', ['a', 2, null]);
    expect(await getPausedAccounts(repos)).toEqual(new Set(['a']));
  });
});
