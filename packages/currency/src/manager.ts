export * from "./base-manager.js";
import { createCurrencyManager } from "./base-manager.js";
import type { CurrencyDefinition, CurrencyManager } from "@honocube/contracts";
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
    });
    // Initial configuration supplies missing definitions, but cannot override
    // durable entries with the same code or restored exchange-rate pairs.
    for (const currency of config.currencies ?? []) {
      if (!manager.getCurrency(currency.code)) manager.addCurrency(currency);
    }
    for (const rate of config.exchangeRates ?? []) {
      if (!manager.getRate(rate.from, rate.to)) await manager.setRate(rate.from, rate.to, rate.rate, rate.source);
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

  async function setRate(from: string, to: string, rate: number, source?: string) {
    if (!(rate > 0)) throw new Error("Exchange rate must be greater than 0");
    const item = { from: from.toUpperCase(), to: to.toUpperCase(), rate, inverseRate: 1 / rate, source, updatedAt: new Date().toISOString() };
    if (config.rateStore) await config.rateStore.upsert(item);
    await manager.setRate(from, to, rate, source);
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
    listRates: () => manager.listRates(),
    getRate: (from, to) => manager.getRate(from, to),
    setRatePersisted: setRate,
    setRate,
    deleteRate: async (from, to) => {
      if (config.rateStore && !(await config.rateStore.delete(from, to))) return false;
      return manager.deleteRate(from, to);
    },
    refreshRates: async () => {
      if (!config.rateProvider) throw new Error("No rate provider configured.");
      for (const item of await config.rateProvider(base)) await setRate(item.from, item.to, item.rate, item.source);
      return manager.listRates();
    },
    convert: (amount, from, to) => manager.convert(amount, from, to),
    normalizeToBase: (amount, from) => manager.normalizeToBase(amount, from),
    formatAmount: (amount, code, options) => manager.formatAmount(amount, code, options),
  };
  await replaceFromStore();
  return facade;
}
