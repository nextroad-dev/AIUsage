import type { Repos } from "@/db/repos";

export type BillingCycle = "monthly" | "yearly";

/** What the user pays for an account's plan; providers don't report prices. */
export interface Price {
  amount: number;
  currency: "USD" | "CNY";
  cycle?: BillingCycle;
}

const KEY = "prices";
const RENEWALS_KEY = "manual-renewals";
const CURRENCY_KEY = "currency-display";
const PAUSED_KEY = "paused-accounts";

/** Monthly equivalent of a price: yearly plans are spread over the twelve months. */
export function monthlyEquivalent(p: Price): number {
  return p.cycle === "yearly" ? p.amount / 12 : p.amount;
}

export async function getPrices(repos: Repos): Promise<Record<string, Price>> {
  const raw = await repos.settings.getJson<Record<string, Price>>(KEY, {});
  const out: Record<string, Price> = {};
  for (const [id, p] of Object.entries(raw ?? {})) {
    if (
      p &&
      typeof p.amount === "number" &&
      p.amount > 0 &&
      (p.currency === "USD" || p.currency === "CNY")
    ) {
      // older versions only stored amount and currency; invalid cycles also fall back to monthly
      const cycle =
        p.cycle === "yearly" || p.cycle === "monthly" ? p.cycle : undefined;
      out[id] = cycle
        ? { amount: p.amount, currency: p.currency, cycle }
        : {
            amount: p.amount,
            currency: p.currency,
          };
    }
  }
  return out;
}

/** Set or clear (`null`) the price of one account. */
export async function setPrice(
  repos: Repos,
  accountId: string,
  price: Price | null,
): Promise<void> {
  const all = await getPrices(repos);
  if (price && price.amount > 0) all[accountId] = price;
  else delete all[accountId];
  await repos.settings.setJson(KEY, all);
}

export async function clearPrices(repos: Repos): Promise<void> {
  await repos.settings.setJson(KEY, {});
}

// ---------------- manual renewals ----------------

export async function getManualRenewals(
  repos: Repos,
): Promise<Record<string, string>> {
  const raw = await repos.settings.getJson<Record<string, string>>(
    RENEWALS_KEY,
    {},
  );
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, iso] of Object.entries(raw)) {
    if (typeof iso === "string" && Number.isFinite(Date.parse(iso)))
      out[id] = iso;
  }
  return out;
}

export async function setManualRenewal(
  repos: Repos,
  accountId: string,
  iso: string | null,
): Promise<void> {
  const all = await getManualRenewals(repos);
  if (iso && Number.isFinite(Date.parse(iso))) all[accountId] = iso;
  else delete all[accountId];
  await repos.settings.setJson(RENEWALS_KEY, all);
}

export async function clearManualRenewals(repos: Repos): Promise<void> {
  await repos.settings.setJson(RENEWALS_KEY, {});
}

/** Parse a typed `YYYY-MM-DD` date as noon UTC, so the calendar day never shifts. */
export function parseRenewalInput(text: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > days[month - 1]) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T12:00:00.000Z`;
  // The fixed four-digit year and the calendar checks above already establish a valid ISO date.
  return iso;
}

export function formatRenewalInput(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// ---------------- currency display ----------------

export type DisplayCurrency = "none" | "USD" | "CNY";

export interface CurrencyDisplayPrefs {
  displayCurrency: DisplayCurrency;
  /** local conversion rate used to combine USD and CNY totals */
  usdToCny: number;
}

export const DEFAULT_CURRENCY_DISPLAY: CurrencyDisplayPrefs = {
  displayCurrency: "none",
  usdToCny: 7.2,
};

const isDisplayCurrency = (v: unknown): v is DisplayCurrency =>
  v === "none" || v === "USD" || v === "CNY";
const isValidRate = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1000;

export async function getCurrencyDisplay(
  repos: Repos,
): Promise<CurrencyDisplayPrefs> {
  const raw =
    await repos.settings.getJson<Partial<CurrencyDisplayPrefs> | null>(
      CURRENCY_KEY,
      null,
    );
  if (!raw || typeof raw !== "object") return { ...DEFAULT_CURRENCY_DISPLAY };
  return {
    displayCurrency: isDisplayCurrency(raw.displayCurrency)
      ? raw.displayCurrency
      : DEFAULT_CURRENCY_DISPLAY.displayCurrency,
    usdToCny: isValidRate(raw.usdToCny)
      ? raw.usdToCny
      : DEFAULT_CURRENCY_DISPLAY.usdToCny,
  };
}

export async function setCurrencyDisplay(
  repos: Repos,
  prefs: Partial<CurrencyDisplayPrefs>,
): Promise<CurrencyDisplayPrefs> {
  const current = await getCurrencyDisplay(repos);
  const next: CurrencyDisplayPrefs = {
    displayCurrency: isDisplayCurrency(prefs.displayCurrency)
      ? prefs.displayCurrency
      : current.displayCurrency,
    usdToCny: isValidRate(prefs.usdToCny) ? prefs.usdToCny : current.usdToCny,
  };
  await repos.settings.setJson(CURRENCY_KEY, next);
  return next;
}

/**
 * Convert per-currency totals into the user's display currency. Returns undefined when no
 * conversion is configured, the totals are already in that currency, or another currency is
 * present that this local rate cannot convert.
 */
export function convertCurrencyTotals(
  totals: Record<string, number>,
  prefs: CurrencyDisplayPrefs,
): { amount: number; currency: "USD" | "CNY" } | undefined {
  const target = prefs.displayCurrency;
  if (target !== "USD" && target !== "CNY") return undefined;
  const keys = Object.keys(totals);
  if (keys.length === 0) return undefined;
  if (!keys.every((k) => k === "USD" || k === "CNY")) return undefined;
  // one currency that already matches the display currency needs no conversion
  if (keys.every((k) => k === target)) return undefined;
  const rate = prefs.usdToCny;
  if (!Number.isFinite(rate) || rate <= 0) return undefined;
  const usd = totals.USD ?? 0;
  const cny = totals.CNY ?? 0;
  const amount = target === "CNY" ? usd * rate + cny : usd + cny / rate;
  return Number.isFinite(amount) ? { amount, currency: target } : undefined;
}

// ---------------- paused accounts ----------------

export async function getPausedAccounts(repos: Repos): Promise<Set<string>> {
  const raw = await repos.settings.getJson<unknown>(PAUSED_KEY, []);
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((id): id is string => typeof id === "string"));
}

export async function setAccountPaused(
  repos: Repos,
  accountId: string,
  paused: boolean,
): Promise<void> {
  const ids = await getPausedAccounts(repos);
  if (paused) ids.add(accountId);
  else ids.delete(accountId);
  await repos.settings.setJson(PAUSED_KEY, [...ids]);
}

export async function clearPausedAccounts(repos: Repos): Promise<void> {
  await repos.settings.setJson(PAUSED_KEY, []);
}
