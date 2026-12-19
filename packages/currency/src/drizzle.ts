import { eq, and } from "drizzle-orm";
import type { CurrencyDefinition, ExchangeRate } from "@honocube/contracts";
import type { CurrencyStore, ExchangeRateStore } from "./store.js";

export function createDrizzleCurrencyStore(options: { db: any; table: any }): CurrencyStore {
  const { db, table } = options;
  const toRow = (c: CurrencyDefinition) => ({
    code: c.code.toUpperCase(), name: c.name, symbol: c.symbol, decimals: c.decimals,
    symbolPosition: c.symbolPosition ?? null, thousandsSeparator: c.thousandsSeparator ?? null,
    decimalSeparator: c.decimalSeparator ?? null, enabled: c.enabled !== false, isBase: Boolean(c.isBase),
  });
  const fromRow = (r: any): CurrencyDefinition => ({
    code: r.code, name: r.name, symbol: r.symbol, decimals: Number(r.decimals),
    symbolPosition: r.symbolPosition ?? undefined, thousandsSeparator: r.thousandsSeparator ?? undefined,
    decimalSeparator: r.decimalSeparator ?? undefined, enabled: Boolean(r.enabled), isBase: Boolean(r.isBase),
  });
  const store: CurrencyStore = {
    async list() { return (await db.select().from(table)).map(fromRow); },
    async get(code) {
      const [r] = await db.select().from(table).where(eq(table.code, code.toUpperCase())).limit(1);
      return r ? fromRow(r) : undefined;
    },
    async upsert(currency) {
      const item = { ...currency, code: currency.code.toUpperCase() };
      await db.insert(table).values(toRow(item)).onConflictDoUpdate({ target: table.code, set: toRow(item) });
      return item;
    },
    async delete(code) {
      if (!(await store.get(code))) return false;
      await db.delete(table).where(eq(table.code, code.toUpperCase()));
      return true;
    },
    async getBaseCurrency() {
      // is_base predicate + LIMIT 1 in SQL (perf B), not list-and-find.
      const [r] = await db
        .select({ code: table.code })
        .from(table)
        .where(eq(table.isBase, true))
        .limit(1);
      return r?.code;
    },
    async setBaseCurrency(code) {
      const upper = code.toUpperCase();
      const next = await store.get(upper);
      if (!next) throw new Error(`Currency ${upper} is not registered.`);
      await db.transaction(async (tx: any) => {
        // All writes use the active transaction, never the original db client.
        await tx.update(table).set({ isBase: false }).where(eq(table.isBase, true));
        await tx.update(table).set({ isBase: true }).where(eq(table.code, upper));
      });
    },
  };
  return store;
}

export function createDrizzleExchangeRateStore(options: { db: any; table: any }): ExchangeRateStore {
  const { db, table } = options;
  const toRow = (r: ExchangeRate) => ({
    from: r.from.toUpperCase(), to: r.to.toUpperCase(), rate: r.rate,
    inverseRate: r.inverseRate ?? (r.rate > 0 ? 1 / r.rate : null), source: r.source ?? null, updatedAt: r.updatedAt,
  });
  const store: ExchangeRateStore = {
    async list() {
      return (await db.select().from(table)).map((r: any) => ({
        from: r.from, to: r.to, rate: Number(r.rate),
        inverseRate: r.inverseRate == null ? undefined : Number(r.inverseRate),
        source: r.source ?? undefined, updatedAt: r.updatedAt,
      }));
    },
    async upsert(rate) {
      await db.insert(table).values(toRow(rate)).onConflictDoUpdate({ target: [table.from, table.to], set: toRow(rate) });
      return rate;
    },
    async delete(from, to) {
      // Rate lookup by (from,to) in SQL (perf B) — the composite PK
      // serves it; no full rate-table transfer to check existence.
      const pair = and(eq(table.from, from.toUpperCase()), eq(table.to, to.toUpperCase()));
      const [existing] = await db.select({ from: table.from }).from(table).where(pair).limit(1);
      if (!existing) return false;
      await db.delete(table).where(pair);
      return true;
    },
    async clear() { await db.delete(table); },
  };
  return store;
}
