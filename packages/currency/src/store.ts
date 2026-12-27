/**
 * Currency persistence ports. Currencies/rates are GLOBAL platform data
 * (C4): these stores intentionally have no tenant scope. The plugin
 * requires an explicit `scope: "global"` opt-in and a platform-admin
 * authorize for writes; never mount it behind a tenant-level gate.
 */

import type { CurrencyDefinition, ExchangeRate } from "@honocube/contracts";

export interface CurrencyStore {
  list(): CurrencyDefinition[] | Promise<CurrencyDefinition[]>;
  get(code: string): CurrencyDefinition | undefined | Promise<CurrencyDefinition | undefined>;
  upsert(currency: CurrencyDefinition): CurrencyDefinition | Promise<CurrencyDefinition>;
  delete(code: string): boolean | Promise<boolean>;
  getBaseCurrency?(): string | undefined | Promise<string | undefined>;
  setBaseCurrency?(code: string): void | Promise<void>;
}

export interface ExchangeRateStore {
  list(): ExchangeRate[] | Promise<ExchangeRate[]>;
  /** Insert-or-replace one DATED row (from, to, effectiveDate). */
  upsert(rate: ExchangeRate): ExchangeRate | Promise<ExchangeRate>;
  /** One dated row, or every date for the pair when omitted. */
  delete(
    from: string,
    to: string,
    effectiveDate?: string
  ): boolean | Promise<boolean>;
  clear?(): void | Promise<void>;
}
