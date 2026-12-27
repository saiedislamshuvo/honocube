/**
 * Multi-Currency Management & Foreign Exchange Engine (Issue #152).
 * Provides base currency configuration, currency catalog management, exchange rate
 * lookups, and direct/inverse/triangular currency conversions for financial reporting.
 */

// Currency contracts, constants and the pure conversion/formatting algorithms
// live in @honocube/contracts (RFC 0003 Phase 2.1); re-exported so the public
// @honocube/api surface is unchanged. The manager below delegates to them.
import {
  STANDARD_CURRENCIES,
  DEFAULT_BASE_CURRENCY,
  DEFAULT_EXCHANGE_RATES,
  formatMoney,
  convertCurrency,
  effectiveRates,
  exchangeRateDate,
  getExchangeRate,
  rateDateKey,
  snapshotMoney,
  BASE_CURRENCY_SETTING_KEY,
  normalizeDecimal,
  decimalDiv,
  decimalCompare,
  type DecimalInput,
  type CurrencyDefinition,
  type ExchangeRate,
  type CurrencyFormatOptions,
  type ConversionResult,
  type CurrencyManagerConfig,
  type CurrencyManager,
  type RateLookupOptions,
  type SettingsScopeArg,
} from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";

export {
  STANDARD_CURRENCIES,
  DEFAULT_BASE_CURRENCY,
  DEFAULT_EXCHANGE_RATES,
  getCurrencyDefinition,
  getExchangeRate,
  formatMoney,
  convertCurrency,
  effectiveRates,
  exchangeRateDate,
  rateDateKey,
  snapshotMoney,
  BASE_CURRENCY_SETTING_KEY,
  normalizeDecimal,
  decimalDiv,
  decimalCompare,
  type DecimalInput,
} from "@honocube/contracts";

export type {
  CurrencyDefinition,
  ExchangeRate,
  MoneyValue,
  CurrencyFormatOptions,
  ConversionResult,
  FxRatePort,
  CurrencyManagerConfig,
  CurrencyManager,
  RateLookupOptions,
  MoneySnapshot,
} from "@honocube/contracts";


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
    const effectiveDate = exchangeRateDate(r);
    rates.set(`${from}:${to}:${effectiveDate}`, {
      ...r,
      from,
      to,
      effectiveDate,
      rate: normalizeDecimal(r.rate),
      inverseRate: r.inverseRate !== undefined ? normalizeDecimal(r.inverseRate) : (decimalCompare(r.rate, 0) > 0 ? decimalDiv(1, r.rate) : normalizeDecimal(0)),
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

  const listRates = (date?: string): ExchangeRate[] => {
    const all = Array.from(rates.values());
    const rows = date === undefined ? all : effectiveRates(all, date);
    return rows.sort(
      (a, b) =>
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to) ||
        exchangeRateDate(a).localeCompare(exchangeRateDate(b))
    );
  };

  const getRate = (
    from: string,
    to: string,
    options?: RateLookupOptions
  ) => {
    return getExchangeRate(listRates(), from, to, baseCurrency, options);
  };

  const setRate = async (
    from: string,
    to: string,
    rate: DecimalInput,
    source: string = "Manual",
    options?: { effectiveDate?: string }
  ): Promise<ExchangeRate> => {
    const rateDecimal = normalizeDecimal(rate);
    if (decimalCompare(rateDecimal, 0) <= 0) {
      throw new Error("Exchange rate must be greater than 0");
    }
    const f = from.toUpperCase().trim();
    const t = to.toUpperCase().trim();
    const effectiveDate = rateDateKey(options?.effectiveDate);
    const exchangeRate: ExchangeRate = {
      from: f,
      to: t,
      rate: rateDecimal,
      inverseRate: decimalDiv(1, rateDecimal),
      source,
      effectiveDate,
      updatedAt: new Date().toISOString(),
    };
    // Dated rows coexist: setting today's rate never overwrites
    // the rate a past transaction snapshot was computed with.
    rates.set(`${f}:${t}:${effectiveDate}`, exchangeRate);

    if (config.onRateUpdated) {
      await config.onRateUpdated(exchangeRate);
    }

    return exchangeRate;
  };

  const deleteRate = (
    from: string,
    to: string,
    effectiveDate?: string
  ): boolean => {
    const f = from.toUpperCase().trim();
    const t = to.toUpperCase().trim();
    if (effectiveDate !== undefined) {
      return rates.delete(`${f}:${t}:${rateDateKey(effectiveDate)}`);
    }
    let deleted = false;
    for (const key of [...rates.keys()]) {
      if (key.startsWith(`${f}:${t}:`)) deleted = rates.delete(key) || deleted;
    }
    return deleted;
  };

  const refreshRates = async (date?: string): Promise<ExchangeRate[]> => {
    if (!config.rateProvider) {
      throw new Error(
        "No rate provider configured. Pass createCurrencyManager({ rateProvider }) or set rates explicitly."
      );
    }
    const fetched = await config.rateProvider(baseCurrency);
    const now = new Date().toISOString();
    for (const r of fetched || []) {
      if (decimalCompare(r.rate, 0) <= 0) continue;
      const f = r.from.toUpperCase().trim();
      const t = r.to.toUpperCase().trim();
      // Provider rows are dated (their effectiveDate, else today):
      // a refresh adds today's row, history stays untouched, and a
      // redelivered refresh job upserts the same dated row.
      const effectiveDate = r.effectiveDate
        ? rateDateKey(r.effectiveDate)
        : rateDateKey(date);
      rates.set(`${f}:${t}:${effectiveDate}`, {
        ...r,
        from: f,
        to: t,
        rate: normalizeDecimal(r.rate),
        effectiveDate,
        inverseRate: r.inverseRate !== undefined ? normalizeDecimal(r.inverseRate) : decimalDiv(1, r.rate),
        updatedAt: r.updatedAt || now,
      });
    }
    return listRates();
  };

  const convert = (
    amount: DecimalInput,
    from: string,
    to: string,
    options?: RateLookupOptions
  ): ConversionResult => {
    const result = convertCurrency(
      amount,
      from,
      to,
      listRates(),
      options?.baseCurrency ?? baseCurrency,
      options
    );
    return { ...result, updatedAt: new Date().toISOString() };
  };

  const normalizeToBase = (
    amount: DecimalInput,
    from: string,
    options?: RateLookupOptions
  ) => {
    const base = (options?.baseCurrency ?? baseCurrency).toUpperCase();
    const res = convert(amount, from, base, options);
    return {
      amount: res.amount,
      baseAmount: res.convertedAmount,
      rate: res.rate,
      from: res.from,
      baseCurrency: base,
      rateDate: res.rateDate,
      rateSource: res.rateSource,
    };
  };

  const baseCurrencyFor = async (
    scope?: SettingsScopeArg
  ): Promise<string> => {
    // Company base currency is a tenant setting when settings are
    // wired; small apps without settings keep the configured base.
    if (config.settings) {
      const value = await config.settings.get(
        BASE_CURRENCY_SETTING_KEY,
        scope
      );
      if (typeof value === "string" && value.trim()) {
        return value.toUpperCase().trim();
      }
      if (value !== undefined) {
        throw new Error(
          `Tenant setting "${BASE_CURRENCY_SETTING_KEY}" must be a currency code string, got ${JSON.stringify(value)}.`
        );
      }
    }
    return baseCurrency;
  };

  const snapshot = async (
    amount: DecimalInput,
    currency: string,
    options?: RateLookupOptions & { scope?: SettingsScopeArg }
  ) => {
    const base =
      options?.baseCurrency?.toUpperCase().trim() ||
      (await baseCurrencyFor(options?.scope));
    return snapshotMoney({
      amount,
      currency,
      baseCurrency: base,
      rates: listRates(),
      date: options?.date,
    });
  };

  const formatAmount = (
    amount: DecimalInput,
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

  return tagMemoryStore({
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
    baseCurrencyFor,
    snapshot,
    formatAmount,
  }, "currency.manager");
}
