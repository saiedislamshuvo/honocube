/**
 * Multi-currency contracts: ISO-4217 definitions, exchange rates, conversion
 * and formatting. The one definition site — `@honocube/api`'s currency manager
 * delegates here and `@honocube/core` re-exports it.
 */

import {
  normalizeDecimal, decimalMul, decimalDiv, decimalCompare, formatDecimal,
  type DecimalString, type DecimalInput,
} from "./decimal.js";

export interface CurrencyDefinition {
  code: string; // ISO-4217 3-letter code (e.g. "USD", "EUR")
  name: string; // e.g. "US Dollar"
  symbol: string; // e.g. "$", "€"
  decimals: number; // e.g. 2 for USD, 0 for JPY
  symbolPosition?: "prefix" | "suffix";
  thousandsSeparator?: string;
  decimalSeparator?: string;
  isBase?: boolean;
  enabled?: boolean;
}

export interface ExchangeRate {
  from: string;
  to: string;
  /** Exact decimal string — rates are never binary floats. */
  rate: DecimalString;
  inverseRate?: DecimalString;
  source?: string;
  /**
   * Date this rate takes effect, `YYYY-MM-DD` (Frappe Currency
   * Exchange shape). Lookup for a date uses the latest rate on or
   * before it, so a rate set today never rewrites yesterday's
   * transaction. Optional on input: managers normalize a missing
   * date to the `updatedAt` date (or today).
   */
  effectiveDate?: string;
  updatedAt: string;
}

/** Rate as supplied by a developer/provider; normalized to DecimalString on store. */
export type ExchangeRateInput = Omit<ExchangeRate, "rate" | "inverseRate"> & {
  rate: DecimalInput;
  inverseRate?: DecimalInput;
};

/** Options naming which dated rate a lookup/conversion should use. */
export interface RateLookupOptions {
  /** `YYYY-MM-DD` (or an ISO timestamp, whose UTC date is used). Default: today (UTC). */
  date?: string;
  /** Base currency for triangular conversion. Default: manager/config base. */
  baseCurrency?: string;
}

/**
 * Transaction money snapshot — the fields a developer stores ON the
 * transaction row (invoice/order/payment) at posting time. History
 * never changes when rates move later: `baseAmount` was computed
 * with `exchangeRate`, the rate effective on `rateDate` from
 * `rateSource`. Mirrors ERPNext's currency + conversion_rate +
 * base amount triple.
 */
export interface MoneySnapshot {
  amount: DecimalString;
  currency: string;
  baseCurrency: string;
  /** amount × exchangeRate, in baseCurrency. */
  baseAmount: DecimalString;
  /** Rate from `currency` to `baseCurrency` used for baseAmount. */
  exchangeRate: DecimalString;
  /** Effective date of the rate used (`YYYY-MM-DD`). */
  rateDate: string;
  /** Where the rate came from ("Manual", provider name, …). */
  rateSource?: string;
}

export interface MoneyValue {
  amount: DecimalString;
  currency: string;
  baseAmount?: DecimalString;
  exchangeRate?: DecimalString;
}

export interface CurrencyFormatOptions {
  showSymbol?: boolean;
  showCode?: boolean;
  decimals?: number;
  locale?: string;
  symbolPosition?: "prefix" | "suffix";
}

export interface ConversionResult {
  amount: DecimalString;
  convertedAmount: DecimalString;
  from: string;
  to: string;
  rate: DecimalString;
  inverseRate: DecimalString;
  /** Effective date of the (oldest leg of the) rate used. */
  rateDate?: string;
  /** Source of the rate used, when known. */
  rateSource?: string;
  updatedAt?: string;
}

/**
 * Port for fetching real exchange rates (e.g. from an FX API).
 * Honocube ships no rates itself — see `DEFAULT_EXCHANGE_RATES`.
 */
export type FxRatePort = (
  baseCurrency: string
) => Promise<ExchangeRateInput[]> | ExchangeRateInput[];

import type { PluginAuthorizeContext } from "./plugin.js";
import type { SettingsScopeArg, SettingsService } from "./settings.js";

export interface CurrencyManagerConfig {
  baseCurrency?: string;
  currencies?: CurrencyDefinition[];
  exchangeRates?: ExchangeRateInput[];
  /**
   * Port used by `refreshRates()` to fetch real exchange rates.
   * Without it, `refreshRates()` refuses honestly.
   */
  rateProvider?: FxRatePort;
  onRateUpdated?: (rate: ExchangeRate) => void | Promise<void>;
  onBaseCurrencyChanged?: (newBase: string, oldBase: string) => void | Promise<void>;
  /**
   * Route authorize hook (plugin use). Currency data is global (C4):
   * gate `write` actions with a platform-admin check.
   */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /**
   * Optional tenant settings service (contracts interface only — the
   * implementation lives in `@honocube/metadata`). When wired,
   * `snapshot()`/`baseCurrencyFor()` read the company base currency
   * from the `baseCurrency` tenant setting. Small apps omit it and
   * keep the one configured base currency.
   */
  settings?: SettingsService;
}

export interface CurrencyManager {
  getBaseCurrency: () => string;
  setBaseCurrency: (code: string) => Promise<string> | string;
  listCurrencies: (filter?: { enabled?: boolean }) => CurrencyDefinition[];
  getCurrency: (code: string) => CurrencyDefinition | undefined;
  addCurrency: (currency: CurrencyDefinition) => CurrencyDefinition;
  updateCurrency: (code: string, updates: Partial<CurrencyDefinition>) => CurrencyDefinition;
  toggleCurrency: (code: string, enabled?: boolean) => CurrencyDefinition;
  removeCurrency: (code: string) => boolean;
  /** All dated rates, or with `date` the effective set on/before it (one row per pair). */
  listRates: (date?: string) => ExchangeRate[];
  /** Rate effective on `options.date` (default today): latest on/before. */
  getRate: (from: string, to: string, options?: RateLookupOptions) => DecimalString | undefined;
  setRate: (
    from: string,
    to: string,
    rate: DecimalInput,
    source?: string,
    options?: { effectiveDate?: string }
  ) => Promise<ExchangeRate> | ExchangeRate;
  /** Deletes one dated rate; without `effectiveDate`, every date for the pair. */
  deleteRate: (from: string, to: string, effectiveDate?: string) => boolean;
  /**
   * Fetches real rates through the configured `rateProvider` port and merges
   * them. Throws when no provider is configured — honocube ships no pretend rates.
   */
  /** `date` dates provider rows that carry no effectiveDate of their own. */
  refreshRates: (date?: string) => Promise<ExchangeRate[]>;
  convert: (amount: DecimalInput, from: string, to: string, options?: RateLookupOptions) => ConversionResult;
  normalizeToBase: (amount: DecimalInput, from: string, options?: RateLookupOptions) => { amount: DecimalString; baseAmount: DecimalString; rate: DecimalString; from: string; baseCurrency: string; rateDate?: string; rateSource?: string };
  /**
   * Company base currency for a tenant: the `baseCurrency` tenant
   * setting when a settings service is wired and the tenant set one,
   * else the manager's configured base. Single mode: pass no scope.
   */
  baseCurrencyFor: (scope?: SettingsScopeArg) => Promise<string>;
  /**
   * Transaction snapshot: resolves the base currency (explicit >
   * tenant setting > manager base), picks the rate effective on
   * `date`, and returns the fields to store on the transaction.
   */
  snapshot: (
    amount: DecimalInput,
    currency: string,
    options?: RateLookupOptions & { scope?: SettingsScopeArg }
  ) => Promise<MoneySnapshot>;
  formatAmount: (amount: DecimalInput, currencyCode?: string, options?: CurrencyFormatOptions) => string;
}

export const STANDARD_CURRENCIES: Record<string, CurrencyDefinition> = {
  USD: { code: "USD", name: "US Dollar", symbol: "$", decimals: 2, symbolPosition: "prefix", isBase: true, enabled: true },
  EUR: { code: "EUR", name: "Euro", symbol: "€", decimals: 2, symbolPosition: "prefix", enabled: true },
  GBP: { code: "GBP", name: "British Pound", symbol: "£", decimals: 2, symbolPosition: "prefix", enabled: true },
  JPY: { code: "JPY", name: "Japanese Yen", symbol: "¥", decimals: 0, symbolPosition: "prefix", enabled: true },
  CAD: { code: "CAD", name: "Canadian Dollar", symbol: "CA$", decimals: 2, symbolPosition: "prefix", enabled: true },
  AUD: { code: "AUD", name: "Australian Dollar", symbol: "A$", decimals: 2, symbolPosition: "prefix", enabled: true },
  CHF: { code: "CHF", name: "Swiss Franc", symbol: "CHF", decimals: 2, symbolPosition: "prefix", enabled: true },
  CNY: { code: "CNY", name: "Chinese Yuan", symbol: "¥", decimals: 2, symbolPosition: "prefix", enabled: true },
  INR: { code: "INR", name: "Indian Rupee", symbol: "₹", decimals: 2, symbolPosition: "prefix", enabled: true },
  SGD: { code: "SGD", name: "Singapore Dollar", symbol: "S$", decimals: 2, symbolPosition: "prefix", enabled: true },
  BRL: { code: "BRL", name: "Brazilian Real", symbol: "R$", decimals: 2, symbolPosition: "prefix", enabled: true },
  KRW: { code: "KRW", name: "South Korean Won", symbol: "₩", decimals: 0, symbolPosition: "prefix", enabled: true },
  SEK: { code: "SEK", name: "Swedish Krona", symbol: "kr", decimals: 2, symbolPosition: "suffix", enabled: true },
  NZD: { code: "NZD", name: "New Zealand Dollar", symbol: "NZ$", decimals: 2, symbolPosition: "prefix", enabled: true },
  MXN: { code: "MXN", name: "Mexican Peso", symbol: "MX$", decimals: 2, symbolPosition: "prefix", enabled: true },
};

export const DEFAULT_BASE_CURRENCY = "USD";

/**
 * No built-in exchange rates are shipped: rates are real-world data and go
 * stale the moment they are hardcoded. Pass `exchangeRates`, use `setRate`,
 * or configure a `rateProvider` and call `refreshRates()`. Conversions
 * without a rate path fail honestly instead of using made-up numbers.
 */
export const DEFAULT_EXCHANGE_RATES: ExchangeRate[] = [];

/**
 * Resolve currency details by code with standard ISO fallback.
 */
export function getCurrencyDefinition(
  code: string,
  customCurrencies?: CurrencyDefinition[]
): CurrencyDefinition {
  const upper = (code || "USD").toUpperCase().trim();
  if (customCurrencies) {
    const found = customCurrencies.find((c) => c.code.toUpperCase() === upper);
    if (found) return found;
  }
  if (STANDARD_CURRENCIES[upper]) {
    return STANDARD_CURRENCIES[upper];
  }
  return {
    code: upper,
    name: upper,
    symbol: upper,
    decimals: 2,
    symbolPosition: "prefix",
    enabled: true,
  };
}

/**
 * Format currency amount with symbol, decimal precision, and standard separators.
 * The one formatting algorithm — the currency manager's `formatAmount` delegates here.
 */
export function formatMoney(
  amount: DecimalInput,
  currencyCode: string = "USD",
  options: CurrencyFormatOptions = {},
  customCurrencies?: CurrencyDefinition[]
): string {
  const def = getCurrencyDefinition(currencyCode, customCurrencies);
  const decimals = options.decimals ?? def.decimals;
  const showSymbol = options.showSymbol ?? true;
  const showCode = options.showCode ?? false;
  const symbolPos = options.symbolPosition ?? def.symbolPosition ?? "prefix";
  let normalized: DecimalString;
  try {
    normalized = normalizeDecimal(amount);
  } catch {
    return "0.00";
  }
  const sign = normalized.startsWith("-") ? "-" : "";
  const formattedNum = formatDecimal(sign ? normalized.slice(1) : normalized, {
    scale: decimals,
    thousandsSeparator: def.thousandsSeparator || ",",
    decimalSeparator: def.decimalSeparator || ".",
  });

  let result = formattedNum;
  if (showSymbol) {
    result = symbolPos === "prefix" ? `${def.symbol}${result}` : `${result} ${def.symbol}`;
  }
  if (showCode) result = `${result} ${def.code}`;
  return `${sign}${result}`;
}

/** `YYYY-MM-DD` in UTC for a Date / ISO timestamp / date string. */
export function rateDateKey(date?: string | Date): string {
  if (date === undefined) return new Date().toISOString().slice(0, 10);
  if (date instanceof Date) {
    if (Number.isNaN(date.getTime())) throw new Error("Invalid rate date.");
    return date.toISOString().slice(0, 10);
  }
  const key = String(date).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || Number.isNaN(Date.parse(`${key}T00:00:00Z`))) {
    throw new Error(`Rate date must be YYYY-MM-DD (or an ISO timestamp), got ${JSON.stringify(date)}.`);
  }
  return key;
}

/** Effective date of a rate row; legacy rows fall back to updatedAt's date. */
export function exchangeRateDate(rate: Pick<ExchangeRate, "effectiveDate" | "updatedAt">): string {
  return rateDateKey(rate.effectiveDate ?? rate.updatedAt);
}

/**
 * The effective rate set on a date: per (from,to) pair, the latest
 * row effective on or before `date`. Rows effective after `date`
 * never leak into a historical lookup.
 */
export function effectiveRates(
  rates: ExchangeRate[],
  date?: string
): ExchangeRate[] {
  const key = rateDateKey(date);
  const best = new Map<string, ExchangeRate>();
  for (const r of rates) {
    if (decimalCompare(r.rate, 0) <= 0) continue;
    const d = exchangeRateDate(r);
    if (d > key) continue;
    const pair = `${r.from.toUpperCase()}:${r.to.toUpperCase()}`;
    const current = best.get(pair);
    if (!current || exchangeRateDate(current) <= d) {
      best.set(pair, { ...r, effectiveDate: d });
    }
  }
  return [...best.values()];
}

interface ResolvedRate {
  rate: DecimalString;
  rateDate?: string;
  rateSource?: string;
}

function resolveRate(
  rates: ExchangeRate[] | Map<string, DecimalInput>,
  from: string,
  to: string,
  baseCurrency: string,
  date?: string
): ResolvedRate | undefined {
  const lookup = (f: string, t: string): ResolvedRate | undefined => {
    if (f === t) return { rate: normalizeDecimal(1), rateDate: rateDateKey(date) };
    if (Array.isArray(rates)) {
      const effective = effectiveRates(rates, date);
      const direct = effective.find(
        (r) => r.from.toUpperCase() === f && r.to.toUpperCase() === t
      );
      if (direct) {
        return { rate: normalizeDecimal(direct.rate), rateDate: direct.effectiveDate, rateSource: direct.source };
      }
      const inverse = effective.find(
        (r) => r.from.toUpperCase() === t && r.to.toUpperCase() === f
      );
      if (inverse) {
        return { rate: decimalDiv(1, inverse.rate), rateDate: inverse.effectiveDate, rateSource: inverse.source };
      }
    } else if (rates instanceof Map) {
      const key = `${f}:${t}`;
      if (rates.has(key)) return { rate: normalizeDecimal(rates.get(key)!) };
      const invKey = `${t}:${f}`;
      if (rates.has(invKey) && decimalCompare(rates.get(invKey)!, 0) > 0) {
        return { rate: decimalDiv(1, rates.get(invKey)!) };
      }
    }
    return undefined;
  };

  const directRate = lookup(from, to);
  if (directRate !== undefined) return directRate;

  const fromToBase = lookup(from, baseCurrency);
  const toToBase = lookup(to, baseCurrency);
  if (fromToBase !== undefined && toToBase !== undefined && decimalCompare(toToBase.rate, 0) > 0) {
    const dates = [fromToBase.rateDate, toToBase.rateDate].filter(Boolean) as string[];
    const sources = [fromToBase.rateSource, toToBase.rateSource].filter(Boolean) as string[];
    return {
      rate: decimalDiv(fromToBase.rate, toToBase.rate),
      // The snapshot is only as fresh as its oldest leg.
      rateDate: dates.length ? dates.sort()[0] : undefined,
      rateSource: sources.length ? [...new Set(sources)].join(" + ") : undefined,
    };
  }
  return undefined;
}

/**
 * Resolve a rate between two currencies — direct, inverse, or triangular via base.
 * With dated rows, the rate effective on `options.date` (default today)
 * wins: latest on or before that date. Returns undefined when no path exists.
 */
export function getExchangeRate(
  rates: ExchangeRate[] | Map<string, DecimalInput>,
  from: string,
  to: string,
  baseCurrency = DEFAULT_BASE_CURRENCY,
  options?: RateLookupOptions
): DecimalString | undefined {
  return resolveRate(
    rates,
    from.toUpperCase().trim(),
    to.toUpperCase().trim(),
    (options?.baseCurrency ?? baseCurrency).toUpperCase().trim(),
    options?.date
  )?.rate;
}

/**
 * Currency conversion supporting direct rate, inverse rate, and triangular
 * cross-conversion, dated by `options.date`. The one conversion
 * algorithm — the currency manager's `convert` and `getRate` delegate here.
 */
export function convertCurrency(
  amountInput: DecimalInput,
  from: string,
  to: string,
  rates: ExchangeRate[] | Map<string, DecimalInput>,
  baseCurrency = DEFAULT_BASE_CURRENCY,
  options?: RateLookupOptions
): ConversionResult {
  const amount = normalizeDecimal(amountInput);
  const fromUpper = from.toUpperCase().trim();
  const toUpper = to.toUpperCase().trim();
  const date = rateDateKey(options?.date);

  if (fromUpper === toUpper) {
    return {
      amount,
      convertedAmount: amount,
      from: fromUpper,
      to: toUpper,
      rate: normalizeDecimal(1),
      inverseRate: normalizeDecimal(1),
      rateDate: date,
    };
  }

  const resolved = resolveRate(
    rates,
    fromUpper,
    toUpper,
    (options?.baseCurrency ?? baseCurrency).toUpperCase().trim(),
    date
  );
  if (resolved === undefined) {
    throw new Error(
      `Exchange rate path not found between ${fromUpper} and ${toUpper} on ${date}`
    );
  }

  return {
    amount,
    convertedAmount: decimalMul(amount, resolved.rate),
    from: fromUpper,
    to: toUpper,
    rate: resolved.rate,
    inverseRate: decimalDiv(1, resolved.rate),
    rateDate: resolved.rateDate ?? date,
    rateSource: resolved.rateSource,
  };
}

/**
 * Pure transaction snapshot from a rate set — store the result on the
 * transaction row; later rate changes never rewrite it.
 */
export function snapshotMoney(input: {
  amount: DecimalInput;
  currency: string;
  baseCurrency: string;
  rates: ExchangeRate[];
  date?: string;
}): MoneySnapshot {
  const currency = input.currency.toUpperCase().trim();
  const baseCurrency = input.baseCurrency.toUpperCase().trim();
  const converted = convertCurrency(
    input.amount,
    currency,
    baseCurrency,
    input.rates,
    baseCurrency,
    { date: input.date }
  );
  return {
    amount: normalizeDecimal(input.amount),
    currency,
    baseCurrency,
    baseAmount: converted.convertedAmount,
    exchangeRate: converted.rate,
    rateDate: converted.rateDate ?? rateDateKey(input.date),
    rateSource: converted.rateSource,
  };
}
