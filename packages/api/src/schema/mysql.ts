/**
 * MySQL factories for Honocube's two opt-in atomicity tables (P0.2).
 *
 * The kernel owns no schema by default; these tables exist only when a
 * deployment opts into the features that need them:
 *
 * - `write_guards` — required for CAS-bearing writes on batch
 *   drivers without interactive transactions (D1, neon-http) when
 *   `atomicity: { writeGuard: true }` is configured. One guard row is
 *   inserted (and removed) inside each guarded batch; `CHECK (ok = 1)`
 *   makes a CAS mismatch abort and roll back the whole batch.
 * - `naming_counters` — required by naming series (unless a
 *   custom counter port or the explicit legacy-scan opt-in is used).
 *   Keyed by (tenant_id, series); allocation is a single atomic
 *   INSERT ... ON CONFLICT/DUPLICATE KEY statement, so concurrent
 *   creates can never receive the same number. Gaps after a failed
 *   write are expected; duplicates/reuse are not.
 *
 * Create the tables with your migration tool using these factories (or
 * the equivalent DDL in the README "Atomicity" section). Before
 * upgrading an existing naming series, seed the counter from the
 * numeric maximum already issued — including soft-deleted/trashed
 * rows — e.g.:
 *
 *   SELECT MAX(CAST(SUBSTRING(code, 5) AS UNSIGNED)) FROM invoices; -- incl. trashed
 *
 * then call the seed helper below (or run the equivalent upsert).
 */
import { mysqlTable, varchar, bigint, int, primaryKey, check, index, mediumtext } from "drizzle-orm/mysql-core";
import {
  createSqlIdempotencyStorage,
  normalizeIdempotencyArgs,
  type IdempotencyAdapterOptions,
  type IdempotencyStorageOptions,
  type SqlIdempotencyStorage,
} from "./idempotency.js";
import type { TableExecutor } from "./table-executor.js";
import { writeGuardConstraintName } from "./write-guard.js";
import {
  createSqlNamingCounter,
  normalizeNamingCounterArgs,
  type NamingCounter,
  type NamingCounterAdapterOptions,
  type NamingCounterOptions,
} from "./naming-counter.js";
import { assertSqlIdentifier } from "@honocube/contracts";
import { sql } from "drizzle-orm";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMysqlWriteGuardTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("write_guards", nameOrOptions, options);
  assertSqlIdentifier(name);
  return mysqlTable(name, {
    id: varchar("id", { length: 191 }).primaryKey(),
    ok: int("ok").notNull(),
  }, (t) => [check(writeGuardConstraintName(name), sql`${t.ok} = 1`)]);
}

export function declareMysqlNamingCounterTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("naming_counters", nameOrOptions, options);
  assertSqlIdentifier(name);
  return mysqlTable(name, {
    tenantId: varchar("tenant_id", { length: 191 }).notNull().default(""),
    series: varchar("series", { length: 191 }).notNull(),
    value: bigint("value", { mode: "number" }).notNull().default(0),
  }, (t) => [primaryKey({ columns: [t.tenantId, t.series] })]);
}

/**
 * Seeds (raises) a naming counter floor. Never lowers an existing
 * counter, so re-running a seed cannot cause number reuse. `executor`
 * is a Honocube adapter (queryRaw/execute) or a Drizzle db
 * (run/execute/all). `series` is the stored series key: the resolved
 * pattern prefix (plus suffix when the pattern has one).
 */
export async function seedMysqlNamingCounter(
  executor: any,
  seed: { tenantId?: string; series: string; value: number; table?: string; tablePrefix?: string }
): Promise<void> {
  await createSqlNamingCounter("mysql", executor, {
    table: seed.table,
    tablePrefix: seed.tablePrefix,
  }).seed(seed);
}

// ---------------------------------------------------------------------------
// Shipped MySQL idempotency storage (contracts IdempotencyStorage port)
// ---------------------------------------------------------------------------

/**
 * Declares the idempotency table for `createMysqlIdempotencyStorage`.
 * Include it in your Drizzle schema/migrations (or copy the gist from
 * the feature-tables guide); the store never creates tables itself.
 *
 * MySQL shapes: the key is `varchar(191)` (indexed-string rule — never
 * `TEXT PRIMARY KEY`); keys longer than 191 chars are stored hashed by
 * the adapter (see `./idempotency.ts`). Epoch-ms columns are `bigint`
 * (mode number); response body/headers are `mediumtext` JSON text.
 * The expiry index backs `cleanupExpired` and reclaim scans.
 */
export function declareMysqlIdempotencyTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("idempotency_keys", nameOrOptions, options);
  assertSqlIdentifier(name);
  return mysqlTable(name, {
    key: varchar("key", { length: 191 }).primaryKey(),
    fingerprint: varchar("fingerprint", { length: 191 }).notNull(),
    status: varchar("status", { length: 32 }).notNull(), // 'in_flight' | 'completed'
    claimToken: varchar("claim_token", { length: 191 }),
    responseStatus: int("response_status"),
    responseHeaders: mediumtext("response_headers"), // JSON text
    responseBody: mediumtext("response_body"), // JSON text (string bodies stay strings)
    createdAt: bigint("created_at", { mode: "number" }).notNull(), // epoch ms
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(), // epoch ms
  }, (t) => [index(`${name}_expires_at_idx`).on(t.expiresAt)]);
}

export type MysqlIdempotencyTable = ReturnType<typeof declareMysqlIdempotencyTable>;
export type MysqlIdempotencyExecutor = TableExecutor;
export type MysqlIdempotencyStorageOptions =
  IdempotencyStorageOptions<MysqlIdempotencyTable>;
export type MysqlIdempotencyStorage = SqlIdempotencyStorage;

/**
 * Shipped shared idempotency storage over MySQL. Claim uses
 * `INSERT ... ON DUPLICATE KEY UPDATE` with a conditional reclaim and
 * claim-token read-back (MySQL has no RETURNING). Semantics and table
 * ownership are documented in `./idempotency.ts`. Accepts either
 * `(executor, options)` or `({ db, table, columns, transforms, now })`.
 */
export function createMysqlIdempotencyStorage(
  executorOrOptions:
    | MysqlIdempotencyExecutor
    | (() => MysqlIdempotencyExecutor | Promise<MysqlIdempotencyExecutor>)
    | IdempotencyAdapterOptions<any, MysqlIdempotencyTable>,
  options: MysqlIdempotencyStorageOptions = {}
): MysqlIdempotencyStorage {
  const normalized = normalizeIdempotencyArgs(executorOrOptions as any, options);
  return createSqlIdempotencyStorage("mysql", normalized.executor, normalized.options);
}

export type MysqlNamingCounterTable = ReturnType<typeof declareMysqlNamingCounterTable>;
export type MysqlNamingCounterOptions = NamingCounterOptions<MysqlNamingCounterTable>;

/**
 * Reference naming-counter adapter over the mysql counter table:
 * pass your table object (plus a `columns` mapping for renamed
 * columns) and hand the result to `namingSeries.counter`. Allocation
 * joins the kernel write transaction when one is provided.
 */
export function createMysqlNamingCounter(
  executorOrOptions:
    | TableExecutor
    | (() => TableExecutor | Promise<TableExecutor>)
    | NamingCounterAdapterOptions<any, MysqlNamingCounterTable>,
  options: MysqlNamingCounterOptions = {}
): NamingCounter {
  const normalized = normalizeNamingCounterArgs(executorOrOptions as any, options);
  return createSqlNamingCounter("mysql", normalized.executor, normalized.options);
}
