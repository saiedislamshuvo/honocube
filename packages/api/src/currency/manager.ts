/**
 * Multi-Currency Management & Foreign Exchange Engine (Issue #152).
 * Provides base currency configuration, currency catalog management, exchange rate
 * lookups, and direct/inverse/triangular currency conversions for financial reporting.
 */

export interface CurrencyDefinition {
  code: string; // ISO-4217 code
  name: string;
  symbol: string;
  decimals: number;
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

export interface ConversionResult {
  amount: number;
  convertedAmount: number;
  from: string;
  to: string;
  rate: number;
  inverseRate: number;
  updatedAt?: string;
}

export interface CurrencyFormatOptions {
  showSymbol?: boolean;
  showCode?: boolean;
  decimals?: number;
  locale?: string;
  symbolPosition?: "prefix" | "suffix";
}

export interface MoneyValue {
  amount: number;
  currency: string;
  baseAmount?: number;
  exchangeRate?: number;
}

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
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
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
 * Port for fetching real exchange rates (e.g. from an FX API).
 * Honocube ships no rates itself — see `DEFAULT_EXCHANGE_RATES`.
 */
export type FxRatePort = (
  baseCurrency: string
) => Promise<ExchangeRate[]> | ExchangeRate[];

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

export function createCurrencyManager(config: CurrencyManagerConfig = {}): CurrencyManager {
  let baseCurrency = (config.baseCurrency || DEFAULT_BASE_CURRENCY).toUpperCase().trim();
  const currencies = new Map<string, CurrencyDefinition>();
  const rates = new Map<string, ExchangeRate>();

  // Populate default standard currencies
  for (const [code, def] of Object.entries(STANDARD_CURRENCIES)) {
    currencies.set(code, {
      ...def,
      isBase: code === baseCurrency,
    });
  }

  // Populate custom currencies
  if (config.currencies) {
    for (const c of config.currencies) {
      const code = c.code.toUpperCase().trim();
      currencies.set(code, {
        ...c,
        code,
        isBase: code === baseCurrency,
      });
    }
  }

  // Populate rates
  const initialRates = config.exchangeRates || DEFAULT_EXCHANGE_RATES;
  for (const r of initialRates) {
    const from = r.from.toUpperCase().trim();
    const to = r.to.toUpperCase().trim();
    const key = `${from}:${to}`;
    rates.set(key, {
      ...r,
      from,
      to,
      inverseRate: r.inverseRate ?? (r.rate > 0 ? 1 / r.rate : 0),
    });
  }

  const getBaseCurrency = (): string => baseCurrency;

  const setBaseCurrency = async (code: string): Promise<string> => {
    const upper = code.toUpperCase().trim();
    if (!currencies.has(upper)) {
      throw new Error(`Currency ${upper} is not registered.`);
    }
    const oldBase = baseCurrency;
    baseCurrency = upper;

    // Update isBase flags
    for (const [c, def] of currencies.entries()) {
      currencies.set(c, {
        ...def,
        isBase: c === upper,
      });
    }

    if (config.onBaseCurrencyChanged && oldBase !== upper) {
      await config.onBaseCurrencyChanged(upper, oldBase);
    }

    return baseCurrency;
  };

  const listCurrencies = (filter?: { enabled?: boolean }): CurrencyDefinition[] => {
    let list = Array.from(currencies.values());
    if (filter?.enabled !== undefined) {
      list = list.filter((c) => (c.enabled !== false) === filter.enabled);
    }
    return list.sort((a, b) => {
      if (a.isBase) return -1;
      if (b.isBase) return 1;
      return a.code.localeCompare(b.code);
    });
  };

  const getCurrency = (code: string): CurrencyDefinition | undefined => {
    return currencies.get(code.toUpperCase().trim());
  };

  const addCurrency = (currency: CurrencyDefinition): CurrencyDefinition => {
    const code = currency.code.toUpperCase().trim();
    const created: CurrencyDefinition = {
      ...currency,
      code,
      decimals: currency.decimals ?? 2,
      symbol: currency.symbol || code,
      symbolPosition: currency.symbolPosition || "prefix",
      enabled: currency.enabled !== false,
      isBase: code === baseCurrency,
    };
    currencies.set(code, created);
    return created;
  };

  const updateCurrency = (code: string, updates: Partial<CurrencyDefinition>): CurrencyDefinition => {
    const upper = code.toUpperCase().trim();
    const existing = currencies.get(upper);
    if (!existing) {
      throw new Error(`Currency ${upper} not found.`);
    }
    const updated: CurrencyDefinition = {
      ...existing,
      ...updates,
      code: upper,
    };
    currencies.set(upper, updated);
    return updated;
  };

  const toggleCurrency = (code: string, enabled?: boolean): CurrencyDefinition => {
    const upper = code.toUpperCase().trim();
    const existing = currencies.get(upper);
    if (!existing) {
      throw new Error(`Currency ${upper} not found.`);
    }
    const nextEnabled = enabled !== undefined ? enabled : !existing.enabled;
    const updated = { ...existing, enabled: nextEnabled };
    currencies.set(upper, updated);
    return updated;
  };

  const removeCurrency = (code: string): boolean => {
    const upper = code.toUpperCase().trim();
    if (upper === baseCurrency) {
      throw new Error(`Cannot delete base currency (${upper}). Set another base currency first.`);
    }
    return currencies.delete(upper);
  };

  const listRates = (): ExchangeRate[] => {
    return Array.from(rates.values()).sort((a, b) => a.from.localeCompare(b.from));
  };

  const getRate = (from: string, to: string): number | undefined => {
    return getExchangeRate(listRates(), from, to, baseCurrency);
  };

  const setRate = async (
    from: string,
    to: string,
    rate: number,
    source: string = "Manual"
  ): Promise<ExchangeRate> => {
    if (rate <= 0) {
      throw new Error("Exchange rate must be greater than 0");
    }
    const f = from.toUpperCase().trim();
    const t = to.toUpperCase().trim();
    const exchangeRate: ExchangeRate = {
      from: f,
      to: t,
      rate,
      inverseRate: 1 / rate,
      source,
      updatedAt: new Date().toISOString(),
    };
    rates.set(`${f}:${t}`, exchangeRate);

    if (config.onRateUpdated) {
      await config.onRateUpdated(exchangeRate);
    }

    return exchangeRate;
  };

  const deleteRate = (from: string, to: string): boolean => {
    const f = from.toUpperCase().trim();
    const t = to.toUpperCase().trim();
    const deleted = rates.delete(`${f}:${t}`);
    const invDeleted = rates.delete(`${t}:${f}`);
    return deleted || invDeleted;
  };

  const refreshRates = async (): Promise<ExchangeRate[]> => {
    if (!config.rateProvider) {
      throw new Error(
        "No rate provider configured. Pass createCurrencyManager({ rateProvider }) or set rates explicitly."
      );
    }
    const fetched = await config.rateProvider(baseCurrency);
    const now = new Date().toISOString();
    for (const r of fetched || []) {
      const f = r.from.toUpperCase().trim();
      const t = r.to.toUpperCase().trim();
      rates.set(`${f}:${t}`, {
        ...r,
        from: f,
        to: t,
        rate: r.rate,
        inverseRate: r.inverseRate ?? (r.rate > 0 ? 1 / r.rate : 0),
        updatedAt: r.updatedAt || now,
      });
    }
    return listRates();
  };

  const convert = (amount: number, from: string, to: string): ConversionResult => {
    const result = convertCurrency(amount, from, to, listRates(), baseCurrency);
    return { ...result, updatedAt: new Date().toISOString() };
  };

  const normalizeToBase = (
    amount: number,
    from: string
  ): { amount: number; baseAmount: number; rate: number; from: string; baseCurrency: string } => {
    const res = convert(amount, from, baseCurrency);
    return {
      amount,
      baseAmount: res.convertedAmount,
      rate: res.rate,
      from: res.from,
      baseCurrency,
    };
  };

  const formatAmount = (
    amount: number,
    currencyCode?: string,
    options: CurrencyFormatOptions = {}
  ): string => {
    return formatMoney(
      amount,
      (currencyCode || baseCurrency).toUpperCase().trim(),
      options,
      Array.from(currencies.values())
    );
  };

  return {
    getBaseCurrency,
    setBaseCurrency,
    listCurrencies,
    getCurrency,
    addCurrency,
    updateCurrency,
    toggleCurrency,
    removeCurrency,
    listRates,
    getRate,
    setRate,
    deleteRate,
    refreshRates,
    convert,
    normalizeToBase,
    formatAmount,
  };
}
