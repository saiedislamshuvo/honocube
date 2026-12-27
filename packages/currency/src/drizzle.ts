/**
 * Drizzle-backed currency stores (optional — import from
 * `@honocube/currency/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the tables. Currencies/rates are GLOBAL
 * platform data (see store.ts) — no tenant scope, by design.
 *
 * Rates are exact decimals everywhere: `numeric`/`decimal(20, 10)`
 * on PostgreSQL/MySQL and decimal `text` on SQLite/D1 (which has
 * no exact decimal type — `real` would be a binary float). The
 * port boundary is `DecimalString`; the adapter shapes per
 * declared column (string-mode columns take the exact text, a
 * bring-your-own float column still takes a number). Upserts use
 * `ON CONFLICT DO UPDATE` on SQLite/PostgreSQL and
 * `ON DUPLICATE KEY UPDATE` on MySQL (feature-detected on the
 * insert builder; safe here because the only unique key is the
 * primary key). Single-base is enforced by a partial unique index
 * on PostgreSQL/SQLite and by the transactional `setBaseCurrency`
 * everywhere (MySQL has no partial indexes).
 */

import { eq, and } from "drizzle-orm";
import type {
  CurrencyDefinition,
  ExchangeRate,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  createColumnMapper,
  exchangeRateDate,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeDecimalForColumn,
  parseDecimalColumn,
  decimalCompare,
  decimalDiv,
  shapeTimestampForColumn,
  parseTimestampColumn,
} from "@honocube/contracts";
import type { CurrencyStore, ExchangeRateStore } from "./store.js";

/** Canonical currency fields the adapter maps onto your table. */
export type CurrencyField =
  | "code" | "name" | "symbol" | "decimals" | "symbolPosition"
  | "thousandsSeparator" | "decimalSeparator" | "enabled" | "isBase";

export const CURRENCY_FIELDS: readonly CurrencyField[] = [
  "code", "name", "symbol", "decimals", "symbolPosition",
  "thousandsSeparator", "decimalSeparator", "enabled", "isBase",
];

export type DrizzleCurrencyStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, CurrencyField>;

/** Canonical exchange-rate fields the adapter maps onto your table. */
export type ExchangeRateField =
  | "from" | "to" | "rate" | "inverseRate" | "source" | "effectiveDate"
  | "updatedAt";

export const EXCHANGE_RATE_FIELDS: readonly ExchangeRateField[] = [
  "from", "to", "rate", "inverseRate", "source", "effectiveDate", "updatedAt",
];

export type DrizzleExchangeRateStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, ExchangeRateField>;

/** Insert-or-update by primary key, shaped per dialect builder. */
async function upsertByKey(
  db: any,
  table: any,
  values: Record<string, unknown>,
  target: any
): Promise<void> {
  const insert = db.insert(table).values(values);
  if (typeof insert.onDuplicateKeyUpdate === "function") {
    await insert.onDuplicateKeyUpdate({ set: values });
  } else {
    await insert.onConflictDoUpdate({ target, set: values });
  }
}

export function createDrizzleCurrencyStore<TDb = any, TTable = any>(
  options: DrizzleCurrencyStoreOptions<TDb, TTable>
): CurrencyStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<CurrencyField>({
    table,
    fields: CURRENCY_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "currency store",
  });
  const col = (field: CurrencyField) => mapper.column(field) as any;

  const toValues = (c: CurrencyDefinition) =>
    mapper.toDbValues({
      code: c.code.toUpperCase(),
      name: c.name,
      symbol: c.symbol,
      decimals: c.decimals,
      symbolPosition: c.symbolPosition ?? null,
      thousandsSeparator: c.thousandsSeparator ?? null,
      decimalSeparator: c.decimalSeparator ?? null,
      enabled: shapeBooleanForColumn(col("enabled"), c.enabled !== false),
      isBase: shapeBooleanForColumn(col("isBase"), Boolean(c.isBase)),
    });
  const fromRow = (row: any): CurrencyDefinition => {
    const r = mapper.fromDbRow(row);
    return {
      code: r.code as string,
      name: r.name as string,
      symbol: r.symbol as string,
      decimals: Number(r.decimals),
      symbolPosition: (r.symbolPosition as string | null) ?? undefined,
      thousandsSeparator: (r.thousandsSeparator as string | null) ?? undefined,
      decimalSeparator: (r.decimalSeparator as string | null) ?? undefined,
      enabled: parseBooleanColumn(r.enabled) ?? false,
      isBase: parseBooleanColumn(r.isBase) ?? false,
    } as CurrencyDefinition;
  };
  const store: CurrencyStore = {
    async list() { return (await db.select().from(table)).map(fromRow); },
    async get(code) {
      const [row] = await db.select().from(table).where(eq(col("code"), code.toUpperCase())).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async upsert(currency) {
      const item = { ...currency, code: currency.code.toUpperCase() };
      await upsertByKey(db, table, toValues(item), col("code"));
      return item;
    },
    async delete(code) {
      if (!(await store.get(code))) return false;
      await db.delete(table).where(eq(col("code"), code.toUpperCase()));
      return true;
    },
    async getBaseCurrency() {
      // is_base predicate + LIMIT 1 in SQL (perf B), not list-and-find.
      const [row] = await db
        .select({ code: col("code") })
        .from(table)
        .where(eq(col("isBase"), shapeBooleanForColumn(col("isBase"), true)))
        .limit(1);
      return row?.code;
    },
    async setBaseCurrency(code) {
      const upper = code.toUpperCase();
      const next = await store.get(upper);
      if (!next) throw new Error(`Currency ${upper} is not registered.`);
      const demote = mapper.toDbValues({
        isBase: shapeBooleanForColumn(col("isBase"), false),
      });
      const promote = mapper.toDbValues({
        isBase: shapeBooleanForColumn(col("isBase"), true),
      });
      const isBaseTrue = eq(col("isBase"), shapeBooleanForColumn(col("isBase"), true));
      // Demote-then-promote, atomically, so the partial unique index
      // holds at every statement boundary. D1 rejects SQL BEGIN —
      // its atomic unit is db.batch (libsql batches transactionally
      // too); other dialects use a real transaction. Feature-detected
      // on the db object, never dialect-sniffed.
      if (typeof db.batch === "function") {
        await db.batch([
          db.update(table).set(demote).where(isBaseTrue),
          db.update(table).set(promote).where(eq(col("code"), upper)),
        ]);
      } else {
        await db.transaction(async (tx: any) => {
          // All writes use the active transaction, never the
          // original db client.
          await tx.update(table).set(demote).where(isBaseTrue);
          await tx.update(table).set(promote).where(eq(col("code"), upper));
        });
      }
    },
  };
  return store;
}

export function createDrizzleExchangeRateStore<TDb = any, TTable = any>(
  options: DrizzleExchangeRateStoreOptions<TDb, TTable>
): ExchangeRateStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<ExchangeRateField>({
    table,
    fields: EXCHANGE_RATE_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "exchange rate store",
  });
  const col = (field: ExchangeRateField) => mapper.column(field) as any;

  const toValues = (r: ExchangeRate) =>
    mapper.toDbValues({
      from: r.from.toUpperCase(),
      to: r.to.toUpperCase(),
      rate: shapeDecimalForColumn(col("rate"), r.rate),
      inverseRate: shapeDecimalForColumn(
        col("inverseRate"),
        r.inverseRate ?? (decimalCompare(r.rate, 0) > 0 ? decimalDiv(1, r.rate) : null)
      ),
      source: r.source ?? null,
      effectiveDate: exchangeRateDate(r),
      updatedAt: shapeTimestampForColumn(col("updatedAt"), r.updatedAt),
    });
  const fromRow = (row: any): ExchangeRate => {
    const r = mapper.fromDbRow(row);
    return {
      from: r.from as string,
      to: r.to as string,
      rate: parseDecimalColumn(r.rate)!,
      inverseRate: parseDecimalColumn(r.inverseRate),
      source: (r.source as string | null) ?? undefined,
      effectiveDate: r.effectiveDate as string,
      updatedAt: parseTimestampColumn(r.updatedAt) as string,
    };
  };
  const store: ExchangeRateStore = {
    async list() {
      return (await db.select().from(table)).map(fromRow);
    },
    async upsert(rate) {
      // Dated row identity is (from, to, effective_date): refreshing
      // today's rate never overwrites a past date's row.
      await upsertByKey(db, table, toValues(rate), [
        col("from"),
        col("to"),
        col("effectiveDate"),
      ]);
      return { ...rate, effectiveDate: exchangeRateDate(rate) };
    },
    async delete(from, to, effectiveDate) {
      const pair = and(
        eq(col("from"), from.toUpperCase()),
        eq(col("to"), to.toUpperCase()),
        ...(effectiveDate
          ? [eq(col("effectiveDate"), effectiveDate.slice(0, 10))]
          : [])
      );
      const [existing] = await db.select({ from: col("from") }).from(table).where(pair).limit(1);
      if (!existing) return false;
      await db.delete(table).where(pair);
      return true;
    },
    async clear() { await db.delete(table); },
  };
  return store;
}
