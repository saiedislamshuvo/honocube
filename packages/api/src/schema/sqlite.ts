/**
 * SQLite / Cloudflare D1 factories for Honocube's opt-in tables (P0.2).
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
 * - `idempotency_keys` — backing table for the shipped
 *   `createSqliteIdempotencyStorage` (the shared-store implementation
 *   of the contracts `IdempotencyStorage` claim port). Keyed by the
 *   actor/tenant-scoped idempotency key; claim is a single atomic
 *   upsert that reclaims only expired rows.
 *
 * Create the tables with your migration tool using these factories (or
 * the equivalent DDL in the README "Atomicity" / "Idempotency storage"
 * sections). Before upgrading an existing naming series, seed the
 * counter from the numeric maximum already issued — including
 * soft-deleted/trashed rows — e.g.:
 *
 *   SELECT MAX(CAST(substr(code, 5) AS INTEGER)) FROM invoices; -- incl. trashed
 *
 * then call the seed helper below (or run the equivalent upsert).
 */
import { sqliteTable, text, integer, primaryKey, check, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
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
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertTableIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Invalid table name "${name}": expected a plain SQL identifier.`);
  }
  return name;
}

export function declareSqliteWriteGuardTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("write_guards", nameOrOptions, options);
  assertTableIdentifier(name);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    ok: integer("ok").notNull(),
  }, (t) => [check(writeGuardConstraintName(name), sql`${t.ok} = 1`)]);
}

export function declareSqliteNamingCounterTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("naming_counters", nameOrOptions, options);
  assertTableIdentifier(name);
  return sqliteTable(name, {
    tenantId: text("tenant_id").notNull().default(""),
    series: text("series").notNull(),
    value: integer("value").notNull().default(0),
  }, (t) => [primaryKey({ columns: [t.tenantId, t.series] })]);
}

/**
 * Seeds (raises) a naming counter floor. Never lowers an existing
 * counter, so re-running a seed cannot cause number reuse. `executor`
 * is a Honocube adapter (queryRaw/execute) or a Drizzle db
 * (run/execute/all). `series` is the stored series key: the resolved
 * pattern prefix (plus suffix when the pattern has one).
 */
export async function seedSqliteNamingCounter(
  executor: any,
  seed: { tenantId?: string; series: string; value: number; table?: string; tablePrefix?: string }
): Promise<void> {
  await createSqlNamingCounter("sqlite", executor, {
    table: seed.table,
    tablePrefix: seed.tablePrefix,
  }).seed(seed);
}

// ---------------------------------------------------------------------------
// Shipped SQLite/D1 idempotency storage (contracts IdempotencyStorage port)
// ---------------------------------------------------------------------------

/**
 * Declares the idempotency table for `createSqliteIdempotencyStorage`.
 * Include it in your Drizzle schema/migrations (or run the equivalent
 * DDL from the README); the store never creates tables itself — the
 * kernel owns no schema unless a deployment opts in. The expiry index
 * backs `cleanupExpired` and expired-row reclaim scans.
 */
export function declareSqliteIdempotencyTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("idempotency_keys", nameOrOptions, options);
  assertTableIdentifier(name);
  return sqliteTable(name, {
    key: text("key").primaryKey(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull(), // 'in_flight' | 'completed'
    claimToken: text("claim_token"),
    responseStatus: integer("response_status"),
    responseHeaders: text("response_headers"), // JSON text
    responseBody: text("response_body"), // JSON text (string bodies stay strings)
    createdAt: integer("created_at").notNull(), // epoch ms
    expiresAt: integer("expires_at").notNull(), // epoch ms; lease in-flight, TTL completed
  }, (t) => [index(`${name}_expires_at_idx`).on(t.expiresAt)]);
}


export type SqliteIdempotencyTable = ReturnType<typeof declareSqliteIdempotencyTable>;

/**
 * Executor shapes the store can run statements on:
 * - a Honocube adapter (`queryRaw`, preferred, or `execute`),
 * - a Drizzle SQLite db (`all`, preferred, or `run`/`execute`), or
 * - a D1-shaped binding (`prepare(sql).bind(...params).all()`), e.g. a
 *   Cloudflare D1 database handle.
 * A getter returning any of these (sync or async) is also accepted, for
 * deployments where the handle is only reachable lazily.
 */
export type SqliteIdempotencyExecutor = TableExecutor;

export type SqliteIdempotencyStorageOptions =
  IdempotencyStorageOptions<SqliteIdempotencyTable>;

export type SqliteIdempotencyStorage = SqlIdempotencyStorage;

/**
 * Shipped shared idempotency storage over SQLite/D1, implementing the
 * atomic claim port: two instances (or isolates) sharing one database
 * cannot both execute the same key. Semantics and table ownership are
 * documented in `./idempotency.ts` (shared by every dialect).
 *
 * Accepts either `(executor, options)` or the options-object form
 * `({ db, table, columns, transforms, now })` — pass your table object
 * plus a `columns` mapping to use an existing renamed table.
 */
export function createSqliteIdempotencyStorage(
  executorOrOptions:
    | SqliteIdempotencyExecutor
    | (() => SqliteIdempotencyExecutor | Promise<SqliteIdempotencyExecutor>)
    | IdempotencyAdapterOptions<any, SqliteIdempotencyTable>,
  options: SqliteIdempotencyStorageOptions = {}
): SqliteIdempotencyStorage {
  const normalized = normalizeIdempotencyArgs(
    executorOrOptions as any,
    options
  );
  return createSqlIdempotencyStorage("sqlite", normalized.executor, normalized.options);
}

export type SqliteNamingCounterTable = ReturnType<typeof declareSqliteNamingCounterTable>;
export type SqliteNamingCounterOptions = NamingCounterOptions<SqliteNamingCounterTable>;

/**
 * Reference naming-counter adapter over the sqlite counter table:
 * pass your table object (plus a `columns` mapping for renamed
 * columns) and hand the result to `namingSeries.counter`. Allocation
 * joins the kernel write transaction when one is provided.
 */
export function createSqliteNamingCounter(
  executorOrOptions:
    | TableExecutor
    | (() => TableExecutor | Promise<TableExecutor>)
    | NamingCounterAdapterOptions<any, SqliteNamingCounterTable>,
  options: SqliteNamingCounterOptions = {}
): NamingCounter {
  const normalized = normalizeNamingCounterArgs(executorOrOptions as any, options);
  return createSqlNamingCounter("sqlite", normalized.executor, normalized.options);
}
