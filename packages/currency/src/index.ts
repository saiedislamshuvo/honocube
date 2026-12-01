/**
 * @honocube/currency — multi-currency catalog and FX conversion.
 *
 * Zero built-in rates: supply exchangeRates, setRate, or a rateProvider.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.8.)
 */

export { createCurrencyFeature } from "./feature.js";
export type { CurrencyFeatureOptions } from "./feature.js";
export { createCurrencyManager } from "./manager.js";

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
  Feature,
  FeatureContext,
} from "@honocube/contracts";
