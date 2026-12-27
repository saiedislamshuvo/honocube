export * from "./base-manager.js";
import { createCurrencyManager } from "./base-manager.js";
import type { CurrencyDefinition, CurrencyManager } from "@honocube/contracts";
import { exchangeRateDate, rateDateKey, normalizeDecimal, decimalDiv, decimalCompare, type DecimalInput } from "@honocube/contracts";
import type { PersistentCurrencyManager, PersistentCurrencyManagerConfig } from "./types.js";

/** Canonical-memory facade with awaited persistence and explicit rehydration. */
export async function createPersistentCurrencyManager(
  config: PersistentCurrencyManagerConfig = {},
): Promise<PersistentCurrencyManager> {
  let manager: CurrencyManager;
  let base: string;

  async function replaceFromStore() {
    const currencies = config.store ? await config.store.list() : [];
    const rates = config.rateStore ? await config.rateStore.list() : [];
    base = config.store
      ? (await config.store.getBaseCurrency?.()) ?? config.baseCurrency ?? "USD"
      : config.baseCurrency ?? "USD";
    manager = createCurrencyManager({
      baseCurrency: base,
      currencies: currencies.map((c) => ({ ...c, isBase: c.code === base })),
      exchangeRates: rates,
      settings: config.settings,
    });
    // Initial configuration supplies missing definitions, but cannot override
    // durable entries with the same code or restored exchange-rate pairs.
    for (const currency of config.currencies ?? []) {
      if (!manager.getCurrency(currency.code)) manager.addCurrency(currency);
    }
    for (const rate of config.exchangeRates ?? []) {
      const effectiveDate = exchangeRateDate(rate);
      const exists = manager
        .listRates()
        .some(
          (r) =>
            r.from === rate.from.toUpperCase() &&
            r.to === rate.to.toUpperCase() &&
            exchangeRateDate(r) === effectiveDate
        );
      if (!exists) {
        await setRate(rate.from, rate.to, rate.rate, rate.source, {
          effectiveDate,
        });
      }
    }
    if (!manager.getCurrency(base)) throw new Error(`Base currency ${base} is not registered.`);
  }

  async function addCurrency(currency: CurrencyDefinition) {
    const item = { ...currency, code: currency.code.toUpperCase(), isBase: currency.code.toUpperCase() === base };
    if (config.store) await config.store.upsert(item);
    return manager.addCurrency(item);
  }

  async function removeCurrency(code: string) {
    const upper = code.toUpperCase();
    if (upper === base) throw new Error(`Cannot delete base currency (${upper}). Set another base currency first.`);
    if (!manager.getCurrency(upper)) return false;
    if (config.store && !(await config.store.get(upper))) return false;
    if (config.store) await config.store.delete(upper);
    return manager.removeCurrency(upper);
  }

  async function setRate(
    from: string,
    to: string,
    rate: DecimalInput,
    source?: string,
    options?: { effectiveDate?: string }
  ) {
    const rateDecimal = normalizeDecimal(rate);
    if (decimalCompare(rateDecimal, 0) <= 0) throw new Error("Exchange rate must be greater than 0");
    const item = {
      from: from.toUpperCase(),
      to: to.toUpperCase(),
      rate: rateDecimal,
      inverseRate: decimalDiv(1, rateDecimal),
      source,
      effectiveDate: rateDateKey(options?.effectiveDate),
      updatedAt: new Date().toISOString(),
    };
    if (config.rateStore) await config.rateStore.upsert(item);
    await manager.setRate(from, to, rateDecimal, source, options);
    if (config.onRateUpdated) await config.onRateUpdated(item);
    return item;
  }

  const facade: PersistentCurrencyManager = {
    hydrate: replaceFromStore,
    getBaseCurrency: () => base,
    setBaseCurrency: async (code) => {
      const upper = code.toUpperCase();
      if (!manager.getCurrency(upper)) throw new Error(`Currency ${upper} is not registered.`);
      const old = base;
      // Core manager always disables every former base marker.
      await manager.setBaseCurrency(upper);
      if (config.store) {
        for (const currency of manager.listCurrencies()) {
          await config.store.upsert({ ...currency, isBase: currency.code === upper });
        }
        await config.store.setBaseCurrency?.(upper);
      }
      base = upper;
      if (config.onBaseCurrencyChanged && old !== upper) await config.onBaseCurrencyChanged(upper, old);
      return upper;
    },
    listCurrencies: (filter) => manager.listCurrencies(filter),
    getCurrency: (code) => manager.getCurrency(code),
    addCurrencyAsync: addCurrency,
    addCurrency,
    updateCurrency: async (code, updates) => {
      const existing = manager.getCurrency(code);
      if (!existing) throw new Error(`Currency ${code.toUpperCase()} not found.`);
      return addCurrency({ ...existing, ...updates, isBase: existing.isBase });
    },
    toggleCurrency: async (code, enabled) => {
      const existing = manager.getCurrency(code);
      if (!existing) throw new Error(`Currency ${code.toUpperCase()} not found.`);
      return addCurrency({ ...existing, enabled: enabled ?? existing.enabled === false });
    },
    removeCurrencyAsync: removeCurrency,
    removeCurrency,
    listRates: (date) => manager.listRates(date),
    getRate: (from, to, options) => manager.getRate(from, to, options),
    setRatePersisted: setRate,
    setRate,
    deleteRate: async (from, to, effectiveDate) => {
      if (
        config.rateStore &&
        !(await config.rateStore.delete(from, to, effectiveDate))
      ) {
        return false;
      }
      return manager.deleteRate(from, to, effectiveDate);
    },
    refreshRates: async (date) => {
      if (!config.rateProvider) throw new Error("No rate provider configured.");
      for (const item of await config.rateProvider(base)) {
        await setRate(item.from, item.to, item.rate, item.source, {
          effectiveDate: item.effectiveDate
            ? rateDateKey(item.effectiveDate)
            : rateDateKey(date),
        });
      }
      return manager.listRates();
    },
    convert: (amount, from, to, options) =>
      manager.convert(amount, from, to, options),
    normalizeToBase: (amount, from, options) =>
      manager.normalizeToBase(amount, from, options),
    baseCurrencyFor: (scope) => manager.baseCurrencyFor(scope),
    snapshot: (amount, currency, options) =>
      manager.snapshot(amount, currency, options),
    formatAmount: (amount, code, options) => manager.formatAmount(amount, code, options),
  };
  await replaceFromStore();
  return facade;
}
