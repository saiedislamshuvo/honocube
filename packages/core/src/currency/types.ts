/**
 * Multi-Currency Management & Foreign Exchange Rate Conversion (Issue #152).
 *
 * Re-export shim: the single definitions (types, constants, and the pure
 * conversion/formatting algorithms) live in `@honocube/contracts`'s currency module.
 * This file keeps the `@honocube/core` public surface unchanged.
 *
 * (RFC 0003 Phase 1.4 — Phase 2 moves shared types to `@honocube/contracts`.)
 */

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
  CurrencyManagerConfig,
} from "@honocube/contracts";
