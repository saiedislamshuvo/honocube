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
  getExchangeRate,
  type CurrencyDefinition,
  type ExchangeRate,
  type CurrencyFormatOptions,
  type ConversionResult,
  type CurrencyManagerConfig,
  type CurrencyManager,
} from "@honocube/contracts";

export {
  STANDARD_CURRENCIES,
  DEFAULT_BASE_CURRENCY,
  DEFAULT_EXCHANGE_RATES,
  getCurrencyDefinition,
  getExchangeRate,
  formatMoney,
  convertCurrency,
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
