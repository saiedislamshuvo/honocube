/**
 * PostgreSQL factories for Honocube's two opt-in atomicity tables (P0.2).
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
 *   SELECT MAX(substring(code from 5)::bigint) FROM invoices; -- incl. trashed
 *
 * then call the seed helper below (or run the equivalent upsert).
 */
import { pgTable, text, bigint, integer, primaryKey, check, index } from "drizzle-orm/pg-core";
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

export function declarePostgresWriteGuardTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("write_guards", nameOrOptions, options);
  assertSqlIdentifier(name);
  return pgTable(name, {
    id: text("id").primaryKey(),
    ok: integer("ok").notNull(),
  }, (t) => [check(writeGuardConstraintName(name), sql`${t.ok} = 1`)]);
}

export function declarePostgresNamingCounterTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("naming_counters", nameOrOptions, options);
  assertSqlIdentifier(name);
  return pgTable(name, {
    tenantId: text("tenant_id").notNull().default(""),
    series: text("series").notNull(),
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
export async function seedPostgresNamingCounter(
  executor: any,
  seed: { tenantId?: string; series: string; value: number; table?: string; tablePrefix?: string }
): Promise<void> {
  await createSqlNamingCounter("postgresql", executor, {
    table: seed.table,
    tablePrefix: seed.tablePrefix,
  }).seed(seed);
}

// ---------------------------------------------------------------------------
// Shipped PostgreSQL idempotency storage (contracts IdempotencyStorage port)
// ---------------------------------------------------------------------------

/**
 * Declares the idempotency table for `createPostgresIdempotencyStorage`.
 * Include it in your Drizzle schema/migrations (or copy the gist from
 * the feature-tables guide); the store never creates tables itself.
 * Epoch-ms columns are `bigint` (mode number) — `integer` would
 * overflow. The expiry index backs `cleanupExpired` and reclaim scans.
 */
export function declarePostgresIdempotencyTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("idempotency_keys", nameOrOptions, options);
  assertSqlIdentifier(name);
  return pgTable(name, {
    key: text("key").primaryKey(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull(), // 'in_flight' | 'completed'
    claimToken: text("claim_token"),
    responseStatus: integer("response_status"),
    responseHeaders: text("response_headers"), // JSON text
    responseBody: text("response_body"), // JSON text (string bodies stay strings)
    createdAt: bigint("created_at", { mode: "number" }).notNull(), // epoch ms
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(), // epoch ms
  }, (t) => [index(`${name}_expires_at_idx`).on(t.expiresAt)]);
}

export type PostgresIdempotencyTable = ReturnType<typeof declarePostgresIdempotencyTable>;
export type PostgresIdempotencyExecutor = TableExecutor;
export type PostgresIdempotencyStorageOptions =
  IdempotencyStorageOptions<PostgresIdempotencyTable>;
export type PostgresIdempotencyStorage = SqlIdempotencyStorage;

/**
 * Shipped shared idempotency storage over PostgreSQL. Semantics and
 * table ownership are documented in `./idempotency.ts`. Accepts either
 * `(executor, options)` or `({ db, table, columns, transforms, now })`.
 */
export function createPostgresIdempotencyStorage(
  executorOrOptions:
    | PostgresIdempotencyExecutor
    | (() => PostgresIdempotencyExecutor | Promise<PostgresIdempotencyExecutor>)
    | IdempotencyAdapterOptions<any, PostgresIdempotencyTable>,
  options: PostgresIdempotencyStorageOptions = {}
): PostgresIdempotencyStorage {
  const normalized = normalizeIdempotencyArgs(executorOrOptions as any, options);
  return createSqlIdempotencyStorage("postgresql", normalized.executor, normalized.options);
}

export type PostgresNamingCounterTable = ReturnType<typeof declarePostgresNamingCounterTable>;
export type PostgresNamingCounterOptions = NamingCounterOptions<PostgresNamingCounterTable>;

/**
 * Reference naming-counter adapter over the postgresql counter table:
 * pass your table object (plus a `columns` mapping for renamed
 * columns) and hand the result to `namingSeries.counter`. Allocation
 * joins the kernel write transaction when one is provided.
 */
export function createPostgresNamingCounter(
  executorOrOptions:
    | TableExecutor
    | (() => TableExecutor | Promise<TableExecutor>)
    | NamingCounterAdapterOptions<any, PostgresNamingCounterTable>,
  options: PostgresNamingCounterOptions = {}
): NamingCounter {
  const normalized = normalizeNamingCounterArgs(executorOrOptions as any, options);
  return createSqlNamingCounter("postgresql", normalized.executor, normalized.options);
}
