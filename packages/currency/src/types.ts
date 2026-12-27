import type { CurrencyDefinition, CurrencyManager, CurrencyManagerConfig, ExchangeRate, DecimalInput } from "@honocube/contracts";
import type { CurrencyStore, ExchangeRateStore } from "./store.js";

export interface PersistentCurrencyManagerConfig extends CurrencyManagerConfig {
  store?: CurrencyStore;
  rateStore?: ExchangeRateStore;
}

export interface PersistentCurrencyManager extends Omit<CurrencyManager, "addCurrency" | "updateCurrency" | "toggleCurrency" | "removeCurrency" | "deleteRate"> {
  hydrate(): Promise<void>;
  addCurrencyAsync(currency: CurrencyDefinition): Promise<CurrencyDefinition>;
  addCurrency(currency: CurrencyDefinition): Promise<CurrencyDefinition>;
  updateCurrency(code: string, updates: Partial<CurrencyDefinition>): Promise<CurrencyDefinition>;
  toggleCurrency(code: string, enabled?: boolean): Promise<CurrencyDefinition>;
  removeCurrencyAsync(code: string): Promise<boolean>;
  removeCurrency(code: string): Promise<boolean>;
  deleteRate(
    from: string,
    to: string,
    effectiveDate?: string
  ): Promise<boolean>;
  setRatePersisted(
    from: string,
    to: string,
    rate: DecimalInput,
    source?: string,
    options?: { effectiveDate?: string }
  ): Promise<ExchangeRate>;
}
