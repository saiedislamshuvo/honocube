export type DatabaseStrategy = "transaction" | "batch" | "none";

/**
 * Normalized outcome of one write statement (P0.2 / H4).
 *
 * Every dialect reports writes differently — RETURNING rows
 * (SQLite/D1/PostgreSQL), a MySQL result packet (`affectedRows` /
 * `insertId`), a D1 `meta.changes`, a libSQL `rowsAffected`, a
 * node-postgres `rowCount`. The kernel must never guess from truthiness:
 * a MySQL packet is truthy even when 0 rows matched, which silently
 * passed every compare-and-swap check. Adapters normalize to this shape
 * and the write pipeline consumes only this shape.
 *
 * `record` is the written row when the dialect can return/re-read it,
 * otherwise `null` (delete, or a CAS miss). `affectedRows === 0` on an
 * update/delete/restore is a compare-and-swap miss, never a success.
 */
export interface WriteResult<TSelect = unknown> {
  record: TSelect | null;
  affectedRows: number;
  insertId?: string | number;
}

/**
 * What the underlying driver can actually guarantee (P0.2 / H4).
 *
 * `batch` drivers (D1, libSQL, neon-http) execute a statement list
 * atomically but cannot read between statements. `interactiveTransaction`
 * drivers can run imperative logic inside a real transaction. D1 and
 * neon-http have batch without interactive transactions, so CAS-bearing
 * writes there need the write-guard table (see `atomicity.writeGuard`)
 * or are refused loudly before anything is prepared.
 */
export interface AdapterCapabilities {
  dialect: "postgresql" | "mysql" | "sqlite";
  /** Driver identity, e.g. "d1", "libsql", "neon-http", "mysql2". */
  driver: string;
  batch: boolean;
  interactiveTransaction: boolean;
  /**
   * Whether the interactive transaction can host ASYNC imperative
   * logic (await between statements). Synchronous drivers
   * (better-sqlite3, bun-sqlite, sql-js) commit when the transaction
   * callback returns, so an async callback escapes the transaction:
   * they declare `false` here even though `interactiveTransaction`
   * is true. The transactional workflow posting hook
   * (`transactionalAfterTransition`) requires this and refuses
   * before prepare when it is `false`. Optional for custom
   * adapters; when absent it is assumed to match
   * `interactiveTransaction` — sync/batch-only custom adapters MUST
   * declare it (and `interactiveTransaction`) honestly.
   */
  asyncInteractiveTransaction?: boolean;
  /** Whether INSERT/UPDATE ... RETURNING yields the written row. */
  returning: boolean;
  /**
   * Bind-parameter budget for one statement, used to chunk multi-row
   * INSERTs (`rowsPerChunk = floor(maxParams / columns)`, minimum 1).
   * D1: 100, SQLite: 32766, PostgreSQL/MySQL: 65535. Optional for
   * custom adapters; when absent the kernel budgets conservatively
   * at 100 rather than guessing a larger limit.
   */
  maxParams?: number;
}

// Every key a driver write packet may carry. mysql2's
// ResultSetHeader is fieldCount/affectedRows/insertId/info/
// serverStatus/warningStatus/changedRows — missing `changedRows`
// here made live MySQL inserts unreadable (the tuple was mistaken
// for a RETURNING row and insertId was lost).
const PACKET_KEYS = new Set([
  "affectedRows", "insertId", "rowsAffected", "rowCount", "changes", "changedRows",
  "fieldCount", "warningStatus", "serverStatus", "info", "command",
  "oid", "fields", "rows", "results", "success", "meta", "columns",
  "columnTypes", "lastInsertRowid",
]);

/** True for driver result packets that must never be treated as a record. */
export function isWritePacket(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  const packetLike =
    "affectedRows" in r || "insertId" in r || "rowsAffected" in r ||
    "rowCount" in r || "changes" in r ||
    (r.meta !== null && typeof r.meta === "object" &&
      ("changes" in (r.meta as object) || "last_row_id" in (r.meta as object)));
  if (!packetLike) return false;
  // A RETURNING row may carry columns named like packet fields
  // (rowCount, changes, ...). Such a record has domain keys outside
  // the packet vocabulary — never swallow it as a packet (that made
  // insert() resolve null for tables with a rowCount column).
  const domainKeys = Object.keys(r).filter((k) => !PACKET_KEYS.has(k));
  return domainKeys.length === 0;
}

/**
 * Normalizes any dialect's raw write outcome to a WriteResult.
 * Accepts RETURNING row arrays, MySQL `[packet, fields]` tuples and bare
 * packets, D1 results (`meta.changes`), libSQL ResultSets
 * (`rowsAffected`, optional `rows`), node-postgres results (`rowCount`,
 * optional `rows`) and better-sqlite3 run results (`changes`).
 */
export function normalizeWriteResult<TSelect = any>(raw: unknown): WriteResult<TSelect> {
  if (raw === null || raw === undefined) return { record: null, affectedRows: 0 };
  if (Array.isArray(raw)) {
    // MySQL driver tuple: [ResultSetHeader, FieldPacket[]]
    if (raw.length > 0 && isWritePacket(raw[0])) return normalizeWriteResult(raw[0]);
    return {
      record: (raw[0] as TSelect) ?? null,
      affectedRows: raw.length,
    };
  }
  if (typeof raw === "object") {
    const r = raw as Record<string, any>;
    if (Array.isArray(r.rows) && r.rows.length > 0 && !isWritePacket(r)) {
      return { record: r.rows[0], affectedRows: r.rows.length };
    }
    if (isWritePacket(r) || Array.isArray(r.rows) || r.results !== undefined) {
      const affectedRows = Number(
        r.affectedRows ?? r.rowsAffected ?? r.rowCount ?? r.changes ??
        r.meta?.changes ?? (Array.isArray(r.results) ? r.results.length : 0)
      );
      const insertId = r.insertId ?? r.meta?.last_row_id ?? r.lastInsertRowid;
      const record = Array.isArray(r.rows) && r.rows.length > 0 ? r.rows[0] : null;
      return {
        record,
        affectedRows: Number.isFinite(affectedRows) ? affectedRows : 0,
        ...(insertId !== undefined && insertId !== null && insertId !== 0
          ? { insertId: typeof insertId === "bigint" ? Number(insertId) : insertId }
          : {}),
      };
    }
    // A bare record object (custom adapters / RETURNING single row).
    return { record: raw as TSelect, affectedRows: 1 };
  }
  return { record: null, affectedRows: 0 };
}

/**
 * Capabilities assumed for a custom adapter that does not implement
 * `capabilities()` (pre-P0.2 adapters): it implements `transaction()`
 * and `batch()` per this interface, so both are assumed real. Batch-only
 * custom adapters MUST implement `capabilities()` declaring
 * `interactiveTransaction: false`, or CAS writes will be routed into
 * their `transaction()` implementation.
 */
export function assumedCapabilities(adapter: any): AdapterCapabilities {
  if (typeof adapter?.capabilities === "function") return adapter.capabilities();
  return {
    dialect: adapter?.getDialect?.() ?? "sqlite",
    driver: "custom",
    batch: typeof adapter?.supportsBatch === "function" ? adapter.supportsBatch() : true,
    interactiveTransaction: true,
    returning: true,
    // Unknown driver: conservative multi-row chunk budget.
    maxParams: 100,
  };
}

/**
 * The condition operators the framework builds predicates with.
 *
 * The operators are specific to the ORM the adapter speaks — they are the
 * functions the underlying driver understands — so the framework asks the
 * adapter for them instead of importing them itself. That keeps the core
 * free of a direct dependency on the ORM.
 */
export interface DatabaseOperators {
  eq: (...args: any[]) => any;
  and: (...args: any[]) => any;
  or: (...args: any[]) => any;
  gt: (...args: any[]) => any;
  gte: (...args: any[]) => any;
  lt: (...args: any[]) => any;
  lte: (...args: any[]) => any;
  like: (...args: any[]) => any;
  inArray: (...args: any[]) => any;
  exists: (...args: any[]) => any;
  isNull: (...args: any[]) => any;
  isNotNull: (...args: any[]) => any;
}

export interface OrderByItem {
  field?: string;
  direction?: "asc" | "desc";
  /**
   * Explicit NULL placement. Dialect defaults disagree (PostgreSQL:
   * NULLS LAST for ASC; MySQL/SQLite: NULLS FIRST), so keyset cursor
   * pagination declares it and the adapter renders it per dialect
   * (NULLS FIRST/LAST, or the `(col IS NULL)` ordering on MySQL).
   */
  nulls?: "first" | "last";
  raw?: unknown;
  sql?: unknown;
}

export interface FindManyOptions {
  where?: unknown;
  limit?: number;
  offset?: number;
  orderBy?: OrderByItem | OrderByItem[];
  with?: unknown;
  queryKey?: string;
}

export interface FindFirstOptions {
  where: unknown;
  with?: unknown;
  queryKey?: string;
  orderBy?: OrderByItem | OrderByItem[];
}

export interface DatabaseAdapter<TTable = unknown, TSelect = unknown, TInsert = unknown> {
  findMany(table: TTable, options: FindManyOptions): Promise<TSelect[]>;
  findFirst(table: TTable, options: FindFirstOptions): Promise<TSelect | null>;
  insert(table: TTable, data: TInsert): Promise<TSelect>;

  /**
   * WriteResult-returning writes (P0.2). Required for new adapters:
   * `affectedRows === 0` must be reported honestly so CAS misses are
   * detected. The record-returning `insert`/`update`/`delete` above are
   * kept for compatibility and delegate to these in the Drizzle adapter.
   */
  insertResult(table: TTable, data: TInsert): Promise<WriteResult<TSelect>>;
  updateResult(table: TTable, id: string | number, data: Partial<TInsert>, where?: unknown): Promise<WriteResult<TSelect>>;

  /**
   * Optional multi-row INSERT opt-in (imperative/transaction path):
   * inserts every row in ONE statement and resolves with the written
   * rows. The kernel only calls it for the safe subset of atomic
   * batch creates (identical prepared key sets, no relations, no
   * outbox enlistment, chunked to `capabilities().maxParams`), and
   * only when the dialect returns rows or every row carries a
   * client id — on a non-returning dialect the adapter must re-read
   * the rows by those client ids. Adapters without it keep the
   * per-row `insertResult` path unchanged.
   */
  insertMany?(table: TTable, rows: TInsert[]): Promise<TSelect[]>;
  deleteResult(table: TTable, id: string | number, permanent?: boolean, where?: unknown): Promise<WriteResult<TSelect>>;

  /** Driver guarantees; see AdapterCapabilities. */
  capabilities(): AdapterCapabilities;

  /**
   * Runs a raw SQL statement and returns result rows as plain objects
   * (used by the atomic naming counter). Throws when the driver cannot.
   */
  queryRaw(query: unknown): Promise<any[]>;

  /**
   * Builds the batch CAS guard statement (P0.2 / H4): inserting into the
   * guard table with `ok` computed from whether every CAS predicate
   * still matches, so a mismatch violates `CHECK (ok = 1)` and the
   * driver rolls back the whole batch. `checks` are
   * `{ table, id, predicate }` per CAS-bearing unit; the adapter composes
   * `id = ? AND predicate` itself. Optional: adapters without it cannot
   * serve guard-configured batch CAS writes and the kernel refuses those
   * loudly instead of writing non-atomically.
   */
  guardStatement?(
    guardTable: string | { tableName: string; idColumn: string; okColumn: string },
    token: string,
    checks: Array<{ table: TTable; id: string | number; predicate?: unknown }>
  ): any;
  /** Removes the guard row inserted by `guardStatement` (same batch). */
  guardCleanupStatement?(
    guardTable: string | { tableName: string; idColumn: string; okColumn: string },
    token: string
  ): any;

  /**
   * Updates a single row.
   *
   * `where` is an optional additional predicate that is combined with the
   * row's id. The framework passes the row-level scope and the soft-delete
   * filter, so that a row outside the caller's scope cannot be written even
   * if it is addressed directly by id.
   */
  update(table: TTable, id: string | number, data: Partial<TInsert>, where?: unknown): Promise<TSelect>;

  /**
   * Deletes a single row.
   *
   * `where` is an optional additional predicate that is combined with the
   * row's id, with the same meaning as in `update`.
   */
  delete(table: TTable, id: string | number, permanent?: boolean, where?: unknown): Promise<WriteResult<TSelect>>;
  count(table: TTable, where?: unknown): Promise<number>;
  
  // Transaction support is vital for pivot tables
  transaction<T>(cb: (tx: DatabaseAdapter<TTable, TSelect, TInsert>) => Promise<T>): Promise<T>;
  
  // Batch support for D1 and other performance-sensitive environments
  batch<T = any>(stmts: any[]): Promise<T[]>;

  /**
   * Executes a raw SQL query or tagged template.
   */
  execute?(query: unknown): Promise<any>;

  /**
   * Whether the underlying driver exposes `db.batch()`.
   *
   * Only some Drizzle drivers implement it — `d1`, `libsql`, `neon-http` and
   * `sqlite-proxy` do. `postgres-js`, `node-postgres`, `mysql2` and
   * `better-sqlite3` do not, and calling it there throws
   * "tx.batch is not a function".
   *
   * Optional so that custom adapters written before this method existed keep
   * type-checking. When it is absent the framework assumes batch is
   * available, because `batch()` is a required member of this interface and
   * a custom adapter that implements it can be relied on to work.
   */
  supportsBatch?(): boolean;

  /**
   * Builds a SQL expression that resolves to the id of the parent row that
   * was inserted earlier in the same batch.
   *
   * This is used when a parent row and its children are inserted in a single
   * batch, where the parent's id is not known until the insert has run.
   *
   * The expression must be portable across the dialect in use — SQLite's
   * `last_insert_rowid()` does not exist on Postgres or MySQL — and it must
   * be *stable*: it has to keep resolving to the same parent id for every
   * child, no matter how many inserts run after the parent's insert.
   *
   * Optional so that custom adapters written before this method existed keep
   * type-checking. When it is absent the framework falls back to inserting
   * the parent first and reading its id back, which works everywhere.
   */
  parentIdExpression?(parentTable: unknown, parentIdColumn?: string): unknown;

  // Statement builders for batching. `where` is an additional predicate
  // the adapter COMPOSES with the id predicate (`and(eq(id), where)`)
  // inside the statement — callers must never call `.where(...)` on the
  // returned statement, which in Drizzle replaces the id predicate
  // instead of adding to it (H4).
  insertStmt(table: TTable, data: TInsert): any;
  /**
   * Optional multi-row INSERT statement opt-in (driver-batch path):
   * one statement inserting every row, RETURNING the written rows
   * where the dialect supports it. Same safe-subset gating as
   * `insertMany`; adapters without it keep per-row `insertStmt`.
   */
  insertManyStmt?(table: TTable, rows: TInsert[]): any;
  updateStmt(table: TTable, id: string | number, data: Partial<TInsert>, where?: unknown): any;
  deleteStmt(table: TTable, id: string | number, where?: unknown): any;

  // Helper to get columns for validation/filtering
  getColumnNames(table: TTable): string[];

  /**
   * The condition operators the framework builds predicates with.
   *
   * The core does not import the ORM's operators itself — it asks the
   * adapter for them, so the operators always belong to the driver the
   * adapter talks to.
   */
  getOperators(): DatabaseOperators;

  /**
   * Every column of a table, keyed by the name the framework uses it under.
   */
  getColumns(table: TTable): Record<string, unknown>;

  /**
   * A single column of a table.
   */
  getColumn(table: TTable, name: string): unknown;

  // Advanced access
  getDb(): any;
  getSql(): any;

  /**
   * The SQL dialect in use by the adapter ("postgresql" | "mysql" | "sqlite").
   */
  getDialect?(): "postgresql" | "mysql" | "sqlite";
}
