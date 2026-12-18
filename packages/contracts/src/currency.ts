/**
 * Multi-currency contracts: ISO-4217 definitions, exchange rates, conversion
 * and formatting. The one definition site — `@honocube/api`'s currency manager
 * delegates here and `@honocube/core` re-exports it.
 */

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
  rate: number;
  inverseRate?: number;
  source?: string;
  updatedAt: string;
}

export interface MoneyValue {
  amount: number;
  currency: string;
  baseAmount?: number;
  exchangeRate?: number;
}

export interface CurrencyFormatOptions {
  showSymbol?: boolean;
  showCode?: boolean;
  decimals?: number;
  locale?: string;
  symbolPosition?: "prefix" | "suffix";
}

export interface ConversionResult {
  amount: number;
  convertedAmount: number;
  from: string;
  to: string;
  rate: number;
  inverseRate: number;
  updatedAt?: string;
}

/**
 * Port for fetching real exchange rates (e.g. from an FX API).
 * Honocube ships no rates itself — see `DEFAULT_EXCHANGE_RATES`.
 */
export type FxRatePort = (
  baseCurrency: string
) => Promise<ExchangeRate[]> | ExchangeRate[];

import type { PluginAuthorizeContext } from "./plugin.js";

export interface CurrencyManagerConfig {
  baseCurrency?: string;
  currencies?: CurrencyDefinition[];
  exchangeRates?: ExchangeRate[];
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
  listRates: () => ExchangeRate[];
  getRate: (from: string, to: string) => number | undefined;
  setRate: (from: string, to: string, rate: number, source?: string) => Promise<ExchangeRate> | ExchangeRate;
  deleteRate: (from: string, to: string) => boolean;
  /**
   * Fetches real rates through the configured `rateProvider` port and merges
   * them. Throws when no provider is configured — honocube ships no pretend rates.
   */
  refreshRates: () => Promise<ExchangeRate[]>;
  convert: (amount: number, from: string, to: string) => ConversionResult;
  normalizeToBase: (amount: number, from: string) => { amount: number; baseAmount: number; rate: number; from: string; baseCurrency: string };
  formatAmount: (amount: number, currencyCode?: string, options?: CurrencyFormatOptions) => string;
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
  amount: number,
  currencyCode: string = "USD",
  options: CurrencyFormatOptions = {},
  customCurrencies?: CurrencyDefinition[]
): string {
  if (!Number.isFinite(amount)) return "0.00";
  const def = getCurrencyDefinition(currencyCode, customCurrencies);
  const decimals = options.decimals ?? def.decimals;
  const showSymbol = options.showSymbol ?? true;
  const showCode = options.showCode ?? false;
  const symbolPos = options.symbolPosition ?? def.symbolPosition ?? "prefix";

  const numFixed = Math.abs(amount).toFixed(decimals);
  const parts = numFixed.split(".");
  const intPart = parts[0] || "0";
  const decPart = parts[1];

  const thousandsSep = def.thousandsSeparator || ",";
  const decimalSep = def.decimalSeparator || ".";

  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  const formattedNum = decPart !== undefined ? `${formattedInt}${decimalSep}${decPart}` : formattedInt;
  const sign = amount < 0 ? "-" : "";

  let result = formattedNum;

  if (showSymbol) {
    if (symbolPos === "prefix") {
      result = `${def.symbol}${result}`;
    } else {
      result = `${result} ${def.symbol}`;
    }
  }

  if (showCode) {
    result = `${result} ${def.code}`;
  }

  return `${sign}${result}`;
}

/**
 * Resolve a rate between two currencies — direct, inverse, or triangular via base.
 * Returns undefined when no path exists.
 */
export function getExchangeRate(
  rates: ExchangeRate[] | Map<string, number>,
  from: string,
  to: string,
  baseCurrency = DEFAULT_BASE_CURRENCY
): number | undefined {
  const fromUpper = from.toUpperCase().trim();
  const toUpper = to.toUpperCase().trim();
  const baseUpper = baseCurrency.toUpperCase().trim();

  const lookup = (f: string, t: string): number | undefined => {
    if (f === t) return 1;
    if (Array.isArray(rates)) {
      const direct = rates.find((r) => r.from.toUpperCase() === f && r.to.toUpperCase() === t);
      if (direct && direct.rate > 0) return direct.rate;
      const inverse = rates.find((r) => r.from.toUpperCase() === t && r.to.toUpperCase() === f);
      if (inverse && inverse.rate > 0) return 1 / inverse.rate;
    } else if (rates instanceof Map) {
      const key = `${f}:${t}`;
      if (rates.has(key)) return rates.get(key);
      const invKey = `${t}:${f}`;
      if (rates.has(invKey) && rates.get(invKey)! > 0) return 1 / rates.get(invKey)!;
    }
    return undefined;
  };

  const directRate = lookup(fromUpper, toUpper);
  if (directRate !== undefined) return directRate;

  const fromToBase = lookup(fromUpper, baseUpper);
  const toToBase = lookup(toUpper, baseUpper);
  if (fromToBase !== undefined && toToBase !== undefined && toToBase > 0) {
    return fromToBase / toToBase;
  }

  return undefined;
}

/**
 * Currency conversion supporting direct rate, inverse rate, and triangular
 * cross-conversion. The one conversion algorithm — the currency manager's
 * `convert` and `getRate` delegate here.
 */
export function convertCurrency(
  amount: number,
  from: string,
  to: string,
  rates: ExchangeRate[] | Map<string, number>,
  baseCurrency = DEFAULT_BASE_CURRENCY
): ConversionResult {
  const fromUpper = from.toUpperCase().trim();
  const toUpper = to.toUpperCase().trim();

  if (fromUpper === toUpper) {
    return {
      amount,
      convertedAmount: amount,
      from: fromUpper,
      to: toUpper,
      rate: 1,
      inverseRate: 1,
    };
  }

  const rate = getExchangeRate(rates, fromUpper, toUpper, baseCurrency);
  if (rate === undefined) {
    throw new Error(`Exchange rate path not found between ${fromUpper} and ${toUpper}`);
  }

  return {
    amount,
    convertedAmount: amount * rate,
    from: fromUpper,
    to: toUpper,
    rate,
    inverseRate: 1 / rate,
  };
}
