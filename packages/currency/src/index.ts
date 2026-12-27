/**
 * @honocube/currency — multi-currency catalog and FX conversion.
 *
 * Zero built-in rates: supply exchangeRates, setRate, or a rateProvider.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.8.)
 */

export { createCurrencyPlugin } from "./plugin.js";
export type { CurrencyPluginOptions } from "./plugin.js";
export { createCurrencyManager } from "./base-manager.js";
export { createPersistentCurrencyManager } from "./manager.js";
export {
  createCurrencyRateRefreshJob,
  currencyRateRefreshJobDefinition,
  enqueueCurrencyRateRefresh,
  currencyRateRefreshKey,
  CURRENCY_RATE_REFRESH_JOB_NAME,
} from "./jobs.js";
export type {
  CurrencyRateRefreshPayload,
  CurrencyRateRefreshJobOptions,
} from "./jobs.js";
export type { CurrencyStore, ExchangeRateStore } from "./store.js";
export type { PersistentCurrencyManager, PersistentCurrencyManagerConfig } from "./types.js";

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
} from "@honocube/contracts";

export type {
  CurrencyDefinition,
  ExchangeRate,
  MoneyValue,
  CurrencyFormatOptions,
  ConversionResult,
  MoneySnapshot,
  RateLookupOptions,
  FxRatePort,
  CurrencyManagerConfig,
  CurrencyManager,
  Plugin,
  PluginContext,
} from "@honocube/contracts";
