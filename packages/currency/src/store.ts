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
  upsert(rate: ExchangeRate): ExchangeRate | Promise<ExchangeRate>;
  delete(from: string, to: string): boolean | Promise<boolean>;
  clear?(): void | Promise<void>;
}
