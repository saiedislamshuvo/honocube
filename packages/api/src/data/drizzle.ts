import {
  eq,
  and,
  or,
  sql,
  getTableColumns,
  asc,
  desc,
  count as drizzleCount,
  gt,
  gte,
  lt,
  lte,
  like,
  inArray,
  exists,
  isNull,
  isNotNull
} from "drizzle-orm";
import {
  DatabaseAdapter, DatabaseOperators, FindManyOptions, FindFirstOptions,
  WriteResult, AdapterCapabilities, normalizeWriteResult,
} from "./base.js";

export type DrizzleDialect = "postgresql" | "mysql" | "sqlite";

export interface DrizzleAdapterOptions {
  dialect: DrizzleDialect;
  schema?: Record<string, any>;
  /**
   * Driver identity when it cannot be inferred from the db object.
   * Known drivers: "d1" | "libsql" | "better-sqlite3" | "bun-sqlite" |
   * "sql-js" | "sqlite-proxy" | "neon-http" | "neon-serverless" |
   * "postgres-js" | "node-postgres" | "vercel-postgres" | "pglite" |
   * "mysql2" | "planetscale-serverless". Drives capabilities(): D1,
   * neon-http and sqlite-proxy batch atomically but have no interactive
   * transactions; synchronous drivers cannot host async logic in a
   * transaction callback. Detection reads constructor names, which
   * minification (Workers bundles) destroys \u2014 pass `driver`
   * explicitly there. An unrecognized driver is NOT assumed
   * interactive: capabilities go conservative and a loud warning is
   * emitted, because guessing wrong silently breaks atomicity.
   */
  driver?: string;
  /**
   * SQLite write concurrency within this process. Default
   * `"serialized"`: SQLite has exactly one writer, and a libSQL
   * `:memory:`/embedded client has exactly one connection, which an
   * open interactive transaction holds exclusively — concurrent
   * update/transition transactions (and, on a file database,
   * concurrent batches) otherwise fail with `TRANSACTION_ACTIVE` /
   * `SQLITE_BUSY` 500s. Serialized mode queues adapter operations on
   * a fair read/write lock shared by every adapter wrapping the same
   * client: reads run in parallel, batches and single writes run one
   * at a time alongside reads, and an interactive transaction runs
   * alone (on a single-connection client every other statement would
   * be rejected while it is open). PostgreSQL/MySQL are unaffected.
   *
   * `"parallel"` disables the queue — only for a deployment whose
   * driver genuinely supports concurrent write transactions and
   * where you handle `SQLITE_BUSY` yourself. Multi-process access to
   * one SQLite file is outside any in-process queue either way: use
   * WAL + a per-connection `busy_timeout`, or one process.
   */
  sqliteConcurrency?: "serialized" | "parallel";
  /** Internal: resolved dialect/driver carried into transaction adapters. */
  _resolved?: { dialect: DrizzleDialect; driver: string };
  /** Internal: this adapter already runs inside a transaction. */
  _inTransaction?: boolean;
  /** Internal: shared SQLite lock across adapter instances. */
  _sqliteLock?: SqliteLock;
}

const BATCH_ONLY_DRIVERS = new Set(["d1", "neon-http", "sqlite-proxy"]);
// Synchronous drivers: their transaction callback must not await —
// the driver commits when the callback returns, so async imperative
// logic (the transactional posting hook) cannot run inside it.
const SYNC_DRIVERS = new Set(["better-sqlite3", "bun-sqlite", "sql-js"]);
// Drivers known to host async imperative logic inside a real
// interactive transaction. Anything outside the known sets is
// "unknown" and gets conservative capabilities (see below).
const ASYNC_INTERACTIVE_DRIVERS = new Set([
  "libsql", "postgres-js", "node-postgres", "vercel-postgres",
  "neon-serverless", "pglite", "mysql2", "planetscale-serverless",
]);
const KNOWN_DRIVERS = new Set([
  ...BATCH_ONLY_DRIVERS, ...SYNC_DRIVERS, ...ASYNC_INTERACTIVE_DRIVERS,
]);
const warnedUnknownDrivers = new Set<string>();

/**
 * Fair FIFO read/write lock for single-writer SQLite drivers.
 * Kinds: `shared` (reads — parallel with reads and writes),
 * `write` (batch / single-statement writes — one at a time, but
 * reads may proceed: a file database serves readers during a write
 * and a single-connection client serializes plain statements
 * itself), `exclusive` (interactive transaction — alone, because
 * an open transaction holds the only connection of a
 * `:memory:`/embedded libSQL client and rejects every other
 * statement with TRANSACTION_ACTIVE, and holds the writer lock of
 * a file database). Waiters are granted strictly from the front of
 * the queue so a stream of reads cannot starve a transaction.
 */
type SqliteLockKind = "shared" | "write" | "exclusive";
interface SqliteLock {
  acquire(kind: SqliteLockKind): Promise<() => void>;
}

function createSqliteLock(): SqliteLock {
  const active: Record<SqliteLockKind, number> = { shared: 0, write: 0, exclusive: 0 };
  const queue: Array<{ kind: SqliteLockKind; grant: () => void }> = [];
  const canGrant = (kind: SqliteLockKind): boolean =>
    kind === "exclusive"
      ? active.shared + active.write + active.exclusive === 0
      : kind === "write"
        ? active.write === 0 && active.exclusive === 0
        : active.exclusive === 0;
  const pump = (): void => {
    while (queue.length > 0 && canGrant(queue[0]!.kind)) {
      const waiter = queue.shift()!;
      active[waiter.kind]++;
      waiter.grant();
    }
  };
  return {
    acquire(kind) {
      return new Promise<() => void>((resolve) => {
        queue.push({
          kind,
          grant: () => {
            let released = false;
            resolve(() => {
              if (released) return;
              released = true;
              active[kind]--;
              pump();
            });
          },
        });
        pump();
      });
    },
  };
}

/**
 * One lock per underlying client, shared across adapter instances:
 * two resources (or two apps) wrapping the same libSQL client must
 * queue against each other, not just against themselves. Keyed by
 * the driver client when the Drizzle db exposes one (`$client` /
 * `session.client`), else by the db object itself.
 */
const sqliteLocks = new WeakMap<object, SqliteLock>();
function sqliteLockFor(db: any): SqliteLock {
  const key = db?.$client ?? db?.session?.client ?? db;
  if (key === null || (typeof key !== "object" && typeof key !== "function")) {
    return createSqliteLock();
  }
  let lock = sqliteLocks.get(key);
  if (!lock) {
    lock = createSqliteLock();
    sqliteLocks.set(key, lock);
  }
  return lock;
}

/**
 * Transient SQLite contention: another process/connection holds the
 * writer lock (`SQLITE_BUSY`/`SQLITE_LOCKED`), or a transaction
 * outside this adapter's queue holds the client's connection
 * (`TRANSACTION_ACTIVE`). Drivers wrap the real error in a cause
 * chain (DrizzleQueryError -> LibsqlError), so walk it.
 */
function isSqliteBusyError(error: unknown): boolean {
  let current: any = error;
  for (let depth = 0; current && depth < 6; depth++) {
    const code = String(current.code ?? "");
    const message = String(current.message ?? current);
    if (
      code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" ||
      code === "TRANSACTION_ACTIVE" ||
      /SQLITE_BUSY|SQLITE_LOCKED|TRANSACTION_ACTIVE|database is locked|database table is locked/i.test(message)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

const BUSY_RETRY_ATTEMPTS = 8;
const busyRetryDelay = (attempt: number): Promise<void> =>
  new Promise((resolve) =>
    setTimeout(resolve, Math.min(5 * 2 ** attempt, 80) + Math.random() * 5)
  );

export function createDrizzleAdapter(
  db: any,
  options: DrizzleAdapterOptions
): DatabaseAdapter<unknown, unknown, unknown> {
  const globalSchema = options.schema;

  /**
   * Dialect is resolved ONCE at construction (P0.2). When the live db
   * object exposes a dialect that contradicts the configured one, that
   * is a startup error — silently preferring either side produces
   * dialect-specific SQL (RETURNING, packets, FTS) against the wrong
   * database. Unknown driver shapes fall back to the configured dialect.
   */
  const detectDialect = (): DrizzleDialect | undefined => {
    const name = db?.dialect?.constructor?.name ?? "";
    if (name.includes("Postgres") || name.includes("Pg")) return "postgresql";
    if (name.includes("MySql") || name.includes("Mysql")) return "mysql";
    if (name.includes("SQLite") || name.includes("LibSQL")) return "sqlite";
    return undefined;
  };
  const detected = options._resolved?.dialect ?? detectDialect();
  if (detected && detected !== options.dialect) {
    throw new Error(
      `Honocube dialect mismatch: adapter configured for "${options.dialect}" ` +
      `but the database driver reports "${detected}". Fix the dialect option ` +
      `passed to createDrizzleAdapter; refusing to guess.`
    );
  }
  const dialect: DrizzleDialect = detected ?? options.dialect;
  const resolveDialect = (): DrizzleDialect => dialect;

  const detectedDriver: string | undefined = (() => {
    const names = [
      db?.constructor?.name ?? "",
      db?.session?.constructor?.name ?? "",
      db?.dialect?.constructor?.name ?? "",
    ].join(" ");
    if (/D1/.test(names)) return "d1";
    if (/LibSQL/.test(names)) return "libsql";
    if (/BetterSQLite/.test(names)) return "better-sqlite3";
    if (/BunSQLite/.test(names)) return "bun-sqlite";
    if (/SqlJs|SQLJS/.test(names)) return "sql-js";
    if (/NeonHttp/.test(names)) return "neon-http";
    if (/NeonServerless|Neon/.test(names)) return "neon-serverless";
    if (/PostgresJs/.test(names)) return "postgres-js";
    if (/NodePg/.test(names)) return "node-postgres";
    if (/VercelPg|VercelPostgres/.test(names)) return "vercel-postgres";
    if (/Pglite|PGlite/.test(names)) return "pglite";
    if (/MySql2/.test(names)) return "mysql2";
    if (/PlanetScale/.test(names)) return "planetscale-serverless";
    if (/SQLiteProxy/.test(names)) return "sqlite-proxy";
    return undefined;
  })();
  const declaredDriver = options.driver ?? options._resolved?.driver;
  const driver: string = declaredDriver ?? detectedDriver ?? "unknown";
  const driverKnown = KNOWN_DRIVERS.has(driver);
  if (!driverKnown && !options._resolved) {
    // Minification-fragile detection failed (or an unrecognized driver
    // name was declared). Never assume interactive transactions: the
    // old fallback guessed "postgres"/"mysql2"/"sqlite" and claimed
    // atomicity the driver may not have. Conservative capabilities +
    // a loud, once-per-dialect warning; explicit `driver` fixes it.
    const warnKey = `${dialect}:${driver}`;
    if (!warnedUnknownDrivers.has(warnKey)) {
      warnedUnknownDrivers.add(warnKey);
      console.warn(
        `[HonoCube] Could not identify the ${dialect} database driver ` +
        `(declared/detected: "${driver}"). Constructor-name detection ` +
        `does not survive minification (e.g. Workers bundles). ` +
        `Capabilities are conservative until you pass an explicit ` +
        `driver to createDrizzleAdapter (e.g. driver: "d1" | "libsql" | ` +
        `"postgres-js" | "mysql2" | "better-sqlite3"): interactive ` +
        `transactions are reported unavailable and CAS writes will ` +
        `require the write-guard table or refuse.`
      );
    }
  }

  const capabilities = (): AdapterCapabilities => ({
    dialect,
    driver,
    batch: typeof db?.batch === "function",
    interactiveTransaction:
      ASYNC_INTERACTIVE_DRIVERS.has(driver) || SYNC_DRIVERS.has(driver),
    asyncInteractiveTransaction: ASYNC_INTERACTIVE_DRIVERS.has(driver),
    returning: dialect !== "mysql",
    // Bind-parameter budget for multi-row INSERT chunking. D1 caps a
    // statement at 100 parameters; modern SQLite at 32766;
    // PostgreSQL/MySQL prepared statements at 65535. Unknown drivers
    // budget conservatively at 100.
    maxParams: !driverKnown ? 100
      : driver === "d1" ? 100 : dialect === "sqlite" ? 32766 : 65535,
  });

  /**
   * SQLite single-writer serialization (see `sqliteConcurrency`).
   * Batch-only drivers (D1, sqlite-proxy) are excluded: their
   * statements are queued by the service, and an in-isolate queue
   * would only add head-of-line blocking. An unidentified SQLite
   * driver is serialized conservatively — if it turns out to be a
   * minified D1, queueing batches within one isolate is harmless.
   * Operations issued through a transaction adapter bypass the lock:
   * the transaction already holds it exclusively, and re-acquiring
   * would deadlock. (The same applies to user code: inside a
   * transaction callback, write through the `tx` adapter you were
   * handed, never the root adapter.)
   */
  const sqliteSerialized =
    dialect === "sqlite" &&
    !BATCH_ONLY_DRIVERS.has(driver) &&
    options.sqliteConcurrency !== "parallel";
  const sqliteLock = options._sqliteLock ?? sqliteLockFor(db);
  const inTransaction = options._inTransaction === true;

  /**
   * Run one adapter operation under the SQLite lock, retrying
   * transient busy contention a bounded number of times. Retrying
   * is only enabled where re-running cannot duplicate an effect:
   * reads, atomic batches and single statements (a busy error means
   * the statement did not apply), and transaction *begin* failures
   * before the callback ran (`retryable` callback form). Busy
   * errors from contention outside this process (another process on
   * the same file) are what the retry absorbs; sustained contention
   * still surfaces after the bound — pair a shared file with WAL +
   * `busy_timeout`.
   */
  const withSqliteLock = async <T>(
    kind: SqliteLockKind,
    run: () => Promise<T>,
    retryable: boolean | (() => boolean) = true
  ): Promise<T> => {
    const attempt = async (): Promise<T> => {
      for (let i = 0; ; i++) {
        try {
          return await run();
        } catch (error) {
          const mayRetry =
            dialect === "sqlite" && !inTransaction &&
            (typeof retryable === "function" ? retryable() : retryable);
          if (!mayRetry || i >= BUSY_RETRY_ATTEMPTS - 1 || !isSqliteBusyError(error)) {
            throw error;
          }
          await busyRetryDelay(i);
        }
      }
    };
    if (!sqliteSerialized || inTransaction) return attempt();
    const release = await sqliteLock.acquire(kind);
    try {
      return await attempt();
    } finally {
      release();
    }
  };

  /**
   * The Drizzle operators the framework builds predicates with.
   */
  const getOperators = (): DatabaseOperators => ({
    eq,
    and,
    or,
    gt,
    gte,
    lt,
    lte,
    like,
    inArray,
    exists,
    isNull,
    isNotNull,
  });

  /**
   * Every column of a table, keyed by the name the framework uses it under.
   */
  const getColumns = (table: any): Record<string, unknown> => {
    return getTableColumns(table) as Record<string, unknown>;
  };

  /**
   * A single column of a table.
   */
  const getColumn = (table: any, name: string): unknown => {
    return (getTableColumns(table) as any)[name];
  };

  /**
   * Helper to get the correct DB instance (potentially with a scoped schema)
   */
  const getDbInstance = (_options: FindManyOptions | FindFirstOptions) => db;

  /**
   * One ORDER BY clause, honouring explicit NULL placement. MySQL has
   * no NULLS FIRST/LAST syntax, so placement is rendered as a leading
   * `(col IS NULL)` sort key there; PostgreSQL/SQLite take the syntax.
   */
  const orderClause = (column: any, item: any): any[] => {
    const direction = item?.direction === "desc" ? "desc" : "asc";
    if (!item?.nulls) return [direction === "desc" ? desc(column) : asc(column)];
    if (dialect === "mysql") {
      const nullKey = item.nulls === "last"
        ? sql`(${column} is null) asc`
        : sql`(${column} is null) desc`;
      return [nullKey, direction === "desc" ? desc(column) : asc(column)];
    }
    return [sql`${column} ${sql.raw(direction)} nulls ${sql.raw(item.nulls)}`];
  };

  const assertPageArg = (name: string, value: number | undefined) => {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw new Error(`findMany ${name} must be a non-negative integer, got ${value}.`);
    }
  };

  const findManyImpl = async (table: any, options: FindManyOptions): Promise<unknown[]> => {
    assertPageArg("limit", options.limit);
    assertPageArg("offset", options.offset);
    const dbInstance = getDbInstance(options);

    // 1. Try Relational Query API first
    if (options.queryKey && dbInstance.query?.[options.queryKey]) {
      const relOptions: any = {
        where: options.where,
        // limit: 0 is a real limit (zero rows), never "no limit".
        limit: options.limit,
        offset: options.offset,
        with: options.with,
      };
      if (options.offset !== undefined && options.limit === undefined) {
        // MySQL/SQLite reject OFFSET without LIMIT; MySQL's idiom is
        // LIMIT with the maximum row count, SQLite's is LIMIT -1.
        if (dialect === "mysql") relOptions.limit = sql`18446744073709551615`;
        else if (dialect === "sqlite") relOptions.limit = sql`-1`;
      }

      if (options.orderBy) {
        const orderList = Array.isArray(options.orderBy) ? options.orderBy : [options.orderBy];
        relOptions.orderBy = (cols: any) =>
          orderList.flatMap((item: any) => {
            if (item?.raw || item?.sql) {
              const expr = item.raw || item.sql;
              return [item.direction === "desc" ? desc(expr) : asc(expr)];
            }
            return cols[item.field] ? orderClause(cols[item.field], item) : [];
          });
      }

      return await dbInstance.query[options.queryKey].findMany(relOptions);
    }

    // 2. Fallback to standard Select API
    const query = dbInstance.select().from(table).$dynamic();
    
    if (options.where) {
      if (typeof options.where === 'function') {
        const columns = getTableColumns(table);
        query.where(options.where(columns, getOperators()));
      } else {
        query.where(options.where);
      }
    }

    if (options.orderBy) {
      const orderList = Array.isArray(options.orderBy) ? options.orderBy : [options.orderBy];
      const clauses = orderList.flatMap((item: any) => {
        if (item?.raw || item?.sql) {
          const expr = item.raw || item.sql;
          return [item.direction === "desc" ? desc(expr) : asc(expr)];
        }
        const column = table[item.field];
        return column ? orderClause(column, item) : [];
      });
      if (clauses.length > 0) {
        query.orderBy(...clauses);
      }
    }

    // limit: 0 honored (zero rows); offset without limit is valid on
    // PostgreSQL/SQLite natively and via LIMIT <max> on MySQL, which
    // rejects a bare OFFSET. Truthiness checks here silently dropped
    // both (`if (options.limit)` skipped 0).
    if (options.limit !== undefined) query.limit(options.limit);
    else if (options.offset !== undefined && dialect === "mysql") {
      query.limit(sql`18446744073709551615` as any);
    } else if (options.offset !== undefined && dialect === "sqlite") {
      // SQLite also rejects a bare OFFSET; LIMIT -1 means "no limit"
      // (as raw SQL: Drizzle drops a numeric -1 limit entirely).
      query.limit(sql`-1` as any);
    }
    if (options.offset !== undefined) query.offset(options.offset);

    return await query;
  };

  const findFirstImpl = async (table: any, options: FindFirstOptions): Promise<unknown | null> => {
    const dbInstance = getDbInstance(options);

    if (options.queryKey && dbInstance.query?.[options.queryKey]) {
      const relOptions: any = {
        where: options.where,
        with: options.with
      };
      if (options.orderBy) {
        const orderList = Array.isArray(options.orderBy) ? options.orderBy : [options.orderBy];
        relOptions.orderBy = (cols: any) =>
          orderList.flatMap((item: any) => {
            if (item?.raw || item?.sql) {
              const expr = item.raw || item.sql;
              return [item.direction === "desc" ? desc(expr) : asc(expr)];
            }
            return cols[item.field] ? orderClause(cols[item.field], item) : [];
          });
      }
      return await dbInstance.query[options.queryKey].findFirst(relOptions);
    }

    const results = await findManyImpl(table, { ...options, limit: 1 });
    return results[0] || null;
  };

  const idColumn = (table: any, op: string) => {
    const idCol = (getTableColumns(table) as any).id;
    if (!idCol) throw new Error(`Table must have an 'id' column for ${op}`);
    return idCol;
  };

  /** `id = ? AND predicate` — composed here, never replaced by callers. */
  const composedWhere = (table: any, id: string | number, where?: unknown, op = "updates") => {
    const idCol = idColumn(table, op);
    return where ? and(eq(idCol, id as any), where as any) : eq(idCol, id as any);
  };

  const insertResultImpl = async (table: any, data: unknown): Promise<WriteResult> => {
    if (dialect === "mysql") {
      const raw = await db.insert(table).values(data);
      const packet = normalizeWriteResult(raw);
      // Re-select by id only: client-generated ids (UUIDs) work even
      // though insertId is 0; a generated id we cannot read is a loud
      // error, never a null record downstream (H4).
      const clientId = (data as any)?.id;
      const lookupId = clientId ?? packet.insertId;
      if (lookupId === undefined || lookupId === null || lookupId === 0) {
        throw new Error(
          "MySQL insert succeeded but its generated id could not be read " +
          "(insertId was empty and no client id was supplied). Supply a " +
          "client-generated id (e.g. a UUID) for this table, or use an " +
          "auto-increment primary key."
        );
      }
      const record = await findFirstImpl(table, {
        where: (cols: any, { eq: eqOp }: any) => eqOp(cols.id, lookupId),
      });
      if (!record) {
        throw new Error(
          "MySQL insert succeeded but the written row could not be re-read " +
          `by id ${String(lookupId)}; refusing to return a null record.`
        );
      }
      return { record, affectedRows: packet.affectedRows || 1, insertId: lookupId };
    }
    const raw = await db.insert(table).values(data).returning();
    if (Array.isArray(raw)) {
      if (raw.length === 0) throw new Error("Insert returned no row; refusing to return a null record.");
      return { record: raw[0], affectedRows: raw.length };
    }
    const result = normalizeWriteResult(raw);
    if (!result.record) throw new Error("Insert returned no row; refusing to return a null record.");
    return result;
  };

  const insertImpl = async (table: any, data: unknown): Promise<unknown> =>
    (await insertResultImpl(table, data)).record;

  /**
   * Multi-row INSERT (imperative path): one statement for every row.
   * Returning dialects yield the written rows directly. MySQL has no
   * RETURNING, so the kernel only routes client-id rows here and the
   * written rows are re-read by those ids in one SELECT — generated
   * ids are never guessed from `insertId` contiguity.
   */
  const insertManyImpl = async (table: any, rows: unknown[]): Promise<unknown[]> => {
    if (rows.length === 0) return [];
    if (dialect === "mysql") {
      const clientIds = rows.map((row: any) => row?.id);
      if (clientIds.some((id: any) => id === undefined || id === null)) {
        throw new Error(
          "MySQL multi-row insert requires a client-generated id on every " +
          "row (no RETURNING to read generated ids back). Supply client " +
          "ids (e.g. UUIDs) or use the per-row insert path."
        );
      }
      await db.insert(table).values(rows);
      return findManyImpl(table, {
        where: (cols: any, { inArray: inArrayOp }: any) => inArrayOp(cols.id, clientIds),
      });
    }
    return db.insert(table).values(rows).returning();
  };

  const updateResultImpl = async (table: any, id: string | number, data: any, where?: unknown): Promise<WriteResult> => {
    const condition = composedWhere(table, id, where);
    if (dialect === "mysql") {
      const raw = await db.update(table).set(data).where(condition);
      const packet = normalizeWriteResult(raw);
      if (packet.affectedRows === 0) {
        // MySQL affectedRows counts CHANGED rows by default, not
        // MATCHED rows: a no-op update (same values, e.g. a version
        // bump to the same value or an idempotent re-write) reports 0
        // even though the CAS predicate matched, and treating that as
        // a CAS miss produced false 409s. Distinguish by re-reading
        // with the full composed predicate (id + CAS): a row that
        // still matches was matched-but-unchanged; no row is a real
        // CAS miss. (Deployments may instead set CLIENT_FOUND_ROWS on
        // the mysql2 connection, making affectedRows report matched
        // rows directly; the re-read is then simply never needed for
        // matched rows and stays correct either way.)
        const matched = await findFirstImpl(table, { where: condition });
        if (matched) return { record: matched, affectedRows: 1 };
        return { record: null, affectedRows: 0 };
      }
      // Re-select by id only (not the CAS predicate, which the update
      // itself may have just invalidated, e.g. version bump).
      const record = await findFirstImpl(table, {
        where: (cols: any, { eq: eqOp }: any) => eqOp(cols.id, id),
      });
      return { record, affectedRows: packet.affectedRows };
    }
    const raw = await db.update(table).set(data).where(condition).returning();
    return Array.isArray(raw)
      ? { record: raw[0] ?? null, affectedRows: raw.length }
      : normalizeWriteResult(raw);
  };

  const updateImpl = async (table: any, id: string | number, data: any, where?: unknown): Promise<unknown> =>
    (await updateResultImpl(table, id, data, where)).record;

  const deleteResultImpl = async (table: any, id: string | number, _permanent = false, where?: unknown): Promise<WriteResult> => {
    const condition = composedWhere(table, id, where, "deletion");
    const raw = dialect === "mysql"
      ? await db.delete(table).where(condition)
      : await db.delete(table).where(condition).returning();
    return dialect !== "mysql" && Array.isArray(raw)
      ? { record: raw[0] ?? null, affectedRows: raw.length }
      : normalizeWriteResult(raw);
  };

  const deleteImpl = async (table: any, id: string | number, permanent = false, where?: unknown): Promise<WriteResult> =>
    deleteResultImpl(table, id, permanent, where);

  const countImpl = async (table: any, where?: unknown): Promise<number> => {
    const query = db.select({ value: drizzleCount() }).from(table).$dynamic();
    
    if (where) {
      if (typeof where === 'function') {
        const columns = getTableColumns(table);
        query.where(where(columns, getOperators()));
      } else {
        query.where(where);
      }
    }

    const result = await query;
    return Number(result[0]?.value ?? 0);
  };

  const transactionImpl = async <T>(
    cb: (tx: DatabaseAdapter<unknown, unknown, unknown>) => Promise<T>,
    markEntered: () => void
  ): Promise<T> => {
    // Fail fast (P0.6): batch-only drivers declare
    // interactiveTransaction: false in capabilities(); honour that
    // here instead of issuing BEGIN/COMMIT statements D1 cannot make
    // atomic across requests. Unknown drivers get the same refusal:
    // atomicity is never assumed from an unidentified driver.
    if (BATCH_ONLY_DRIVERS.has(driver) || !driverKnown) {
      const error = new Error(
        `[INTERACTIVE_TRANSACTION_UNSUPPORTED] Driver "${driver}" has no ` +
        `interactive transactions; use batch() for atomic multi-statement ` +
        `writes (with client-generated ids for nested creates), or a driver ` +
        `with interactive transactions such as libSQL.` +
        (!driverKnown
          ? ` The driver could not be identified \u2014 pass an explicit ` +
            `driver to createDrizzleAdapter if this driver does support ` +
            `interactive transactions.`
          : ``)
      ) as Error & { code: string };
      error.code = "INTERACTIVE_TRANSACTION_UNSUPPORTED";
      throw error;
    }
    if (SYNC_DRIVERS.has(driver)) {
      // Synchronous drivers (better-sqlite3/bun-sqlite/sql-js) commit
      // when the transaction callback RETURNS, so handing them the
      // kernel's async callback silently ran every statement after
      // the first await OUTSIDE the transaction. Instead: explicit
      // BEGIN/COMMIT/ROLLBACK around the awaited callback on the
      // single connection. The exclusive SQLite lock (held by the
      // `transaction` wrapper below) serializes concurrent
      // transaction callbacks and holds other adapter operations
      // out, so nothing interleaves or silently joins the open
      // transaction. Statements execute synchronously when awaited
      // on these drivers, so the whole pipeline genuinely runs
      // inside the transaction.
      // Nested transaction() calls join the open transaction (no
      // savepoints); a throw still rolls back the whole unit.
      if (inTransaction) {
        markEntered();
        return cb(createDrizzleAdapter(db, {
          dialect, schema: globalSchema,
          _resolved: { dialect, driver },
          _inTransaction: true, _sqliteLock: sqliteLock,
          sqliteConcurrency: options.sqliteConcurrency,
        }));
      }
      const execRaw = async (text: string) => {
        if (typeof db.run === "function") return db.run(sql.raw(text));
        if (typeof db.execute === "function") return db.execute(sql.raw(text));
        throw new Error(`Sync driver "${driver}" exposes no run/execute for transaction control.`);
      };
      // A busy BEGIN (another process holds the writer lock) fails
      // before the callback runs, so the wrapper may retry it.
      await execRaw("BEGIN");
      try {
        const txAdapter = createDrizzleAdapter(db, {
          dialect, schema: globalSchema,
          _resolved: { dialect, driver },
          _inTransaction: true, _sqliteLock: sqliteLock,
          sqliteConcurrency: options.sqliteConcurrency,
        });
        markEntered();
        const result = await cb(txAdapter);
        await execRaw("COMMIT");
        return result;
      } catch (error) {
        try { await execRaw("ROLLBACK"); } catch { /* already rolled back */ }
        throw error;
      }
    }
    return await db.transaction(async (tx: any) => {
      const txAdapter = createDrizzleAdapter(tx, {
        dialect, schema: globalSchema,
        _resolved: { dialect, driver },
        _inTransaction: true, _sqliteLock: sqliteLock,
        sqliteConcurrency: options.sqliteConcurrency,
      });
      markEntered();
      return await cb(txAdapter);
    });
  };

  /**
   * Interactive transaction under the exclusive SQLite lock: on a
   * single-connection libSQL client an open transaction rejects
   * every concurrent statement, and on a file database concurrent
   * write transactions collide on the one writer lock — queueing
   * here turns both 500s into ordered execution. PostgreSQL/MySQL
   * transactions are not queued. A busy failure before the
   * callback ran (contention from outside this process) is
   * retried; once the callback has run, errors surface as-is —
   * re-running user hooks could duplicate their effects.
   */
  const transaction = async <T>(
    cb: (tx: DatabaseAdapter<unknown, unknown, unknown>) => Promise<T>
  ): Promise<T> => {
    let entered = false;
    return withSqliteLock(
      "exclusive",
      () => transactionImpl(cb, () => { entered = true; }),
      () => !entered
    );
  };

  const batchImpl = async <T = any>(stmts: any[]): Promise<T[]> => {
    return await db.batch(stmts);
  };

  const supportsBatch = (): boolean => {
    return typeof db?.batch === "function";
  };

  // A batch cannot read the generated parent id before its children run, and
  // guessing it from the table ("latest id") is unsafe under concurrency and
  // for non-sequential ids. Returning undefined routes nested creates through
  // the transactional imperative path, which reads the actual inserted id.
  const parentIdExpression = (_parentTable: any, _parentIdColumn = "id"): any => {
    return undefined;
  };

  const insertStmt = (table: any, data: unknown): any => {
    if (dialect === "mysql") {
      return db.insert(table).values(data);
    }
    return db.insert(table).values(data).returning();
  };

  /** Multi-row INSERT statement for driver batches (see insertMany). */
  const insertManyStmt = (table: any, rows: unknown[]): any => {
    if (dialect === "mysql") {
      return db.insert(table).values(rows);
    }
    return db.insert(table).values(rows).returning();
  };

  const updateStmt = (table: any, id: string | number, data: any, where?: unknown): any => {
    const condition = composedWhere(table, id, where);
    if (dialect === "mysql") {
      return db.update(table).set(data).where(condition);
    }
    return db.update(table).set(data).where(condition).returning();
  };

  const deleteStmt = (table: any, id: string | number, where?: unknown): any => {
    const condition = composedWhere(table, id, where, "deletion");
    if (dialect === "mysql") return db.delete(table).where(condition);
    return db.delete(table).where(condition).returning();
  };

  const rawStatement = (query: any): any => {
    // A statement object usable inside db.batch() for this driver.
    if (typeof db.run === "function") {
      const raw = db.run(query);
      if (driver === "d1" && typeof db.$client?.prepare === "function" &&
          typeof raw?.getQuery === "function") {
        // Drizzle's D1 batch cannot batch a raw statement with bound
        // parameters (SQLiteRaw._prepare() returns itself, which has
        // no .stmt for the session to bind) \u2014 every guarded CAS
        // write on real D1 crashed. Wrap it as the prepared-query
        // shape the D1 session expects, with a real D1 prepared
        // statement for binding.
        return {
          _prepare: () => {
            const built = raw.getQuery();
            return {
              getQuery: () => built,
              stmt: db.$client.prepare(built.sql),
              mapResult: (result: any) => result,
              isResponseInArrayMode: () => false,
            };
          },
        };
      }
      return raw;
    }
    if (typeof db.execute === "function") return db.execute(query);
    if (typeof db.all === "function") return db.all(query);
    throw new Error("Underlying database does not support raw statements");
  };

  const assertIdentifier = (name: string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Invalid table name "${name}": expected a plain SQL identifier.`);
    }
    return name;
  };

  /**
   * Batch CAS guard (H4): one statement, first in the batch, inserting
   * ok=1 only if every CAS predicate still matches; otherwise ok=0
   * violates CHECK (ok = 1) and the driver rolls back the whole batch.
   */
  const guardStatement = (
    guardTable: string | { tableName: string; idColumn: string; okColumn: string },
    token: string,
    checks: Array<{ table: any; id: string | number; predicate?: unknown }>
  ): any => {
    const shape =
      typeof guardTable === "string"
        ? { tableName: guardTable, idColumn: "id", okColumn: "ok" }
        : guardTable;
    const tableName = assertIdentifier(shape.tableName);
    const idColumn = assertIdentifier(shape.idColumn);
    const okColumn = assertIdentifier(shape.okColumn);
    const conditions = checks.map((check) => {
      const condition = composedWhere(check.table, check.id, check.predicate);
      return sql`exists (select 1 from ${check.table} where ${condition})`;
    });
    const allMatch = conditions.length > 0
      ? sql.join(conditions, sql` and `)
      : sql`1 = 1`;
    return rawStatement(
      sql`insert into ${sql.identifier(tableName)} (${sql.identifier(idColumn)}, ${sql.identifier(okColumn)}) select ${token}, case when ${allMatch} then 1 else 0 end`
    );
  };

  const guardCleanupStatement = (
    guardTable: string | { tableName: string; idColumn: string; okColumn: string },
    token: string
  ): any => {
    const shape =
      typeof guardTable === "string"
        ? { tableName: guardTable, idColumn: "id", okColumn: "ok" }
        : guardTable;
    const tableName = assertIdentifier(shape.tableName);
    const idColumn = assertIdentifier(shape.idColumn);
    return rawStatement(
      sql`delete from ${sql.identifier(tableName)} where ${sql.identifier(idColumn)} = ${token}`
    );
  };

  const getColumnNames = (table: any): string[] => {
    return Object.keys(getTableColumns(table));
  };

  const getDb = (): any => db;

  const getSql = (): any => sql;

  const getDialect = (): DrizzleDialect => resolveDialect();

  const executeImpl = async (query: any): Promise<any> => {
    if (typeof db.run === "function") {
      return await db.run(query);
    }
    if (typeof db.execute === "function") {
      return await db.execute(query);
    }
    throw new Error("Underlying database does not support execute or run");
  };

  /**
   * Raw SQL returning plain row objects across drivers: better-sqlite3
   * `all`, libSQL/D1 `run` (ResultSet/D1Result), PostgreSQL/MySQL
   * `execute` (rows array / [rows, fields] / { rows }).
   */
  const queryRawImpl = async (query: any): Promise<any[]> => {
    let raw: any;
    if (typeof db.all === "function") raw = await db.all(query);
    else if (typeof db.execute === "function" && dialect !== "sqlite") raw = await db.execute(query);
    else if (typeof db.run === "function") raw = await db.run(query);
    else if (typeof db.execute === "function") raw = await db.execute(query);
    else throw new Error("Underlying database does not support raw queries (all/execute/run)");
    if (Array.isArray(raw)) {
      // MySQL tuple [rows, fields] vs a plain rows array.
      if (raw.length === 2 && Array.isArray(raw[0]) && Array.isArray(raw[1])) return raw[0];
      return raw;
    }
    if (Array.isArray(raw?.rows)) return raw.rows;
    if (Array.isArray(raw?.results)) return raw.results;
    return raw == null ? [] : [raw];
  };

  // Public operations under the SQLite lock (no-ops for
  // PostgreSQL/MySQL, batch-only drivers, `sqliteConcurrency:
  // "parallel"`, and transaction adapters — see withSqliteLock).
  // Reads are shared, writes/batches/execute are write-locked,
  // transactions (above) are exclusive. Internal composition uses
  // the *Impl functions directly so an operation never re-acquires
  // a lock it already holds.
  const findMany = (table: any, options: FindManyOptions) =>
    withSqliteLock("shared", () => findManyImpl(table, options));
  const findFirst = (table: any, options: FindFirstOptions) =>
    withSqliteLock("shared", () => findFirstImpl(table, options));
  const insert = (table: any, data: unknown) =>
    withSqliteLock("write", () => insertImpl(table, data));
  const insertResult = (table: any, data: unknown) =>
    withSqliteLock("write", () => insertResultImpl(table, data));
  const insertMany = (table: any, rows: unknown[]) =>
    withSqliteLock("write", () => insertManyImpl(table, rows));
  const update = (table: any, id: string | number, data: any, where?: unknown) =>
    withSqliteLock("write", () => updateImpl(table, id, data, where));
  const updateResult = (table: any, id: string | number, data: any, where?: unknown) =>
    withSqliteLock("write", () => updateResultImpl(table, id, data, where));
  const deleteFn = (table: any, id: string | number, permanent = false, where?: unknown) =>
    withSqliteLock("write", () => deleteImpl(table, id, permanent, where));
  const deleteResult = (table: any, id: string | number, permanent = false, where?: unknown) =>
    withSqliteLock("write", () => deleteResultImpl(table, id, permanent, where));
  const count = (table: any, where?: unknown) =>
    withSqliteLock("shared", () => countImpl(table, where));
  const batch = <T = any>(stmts: any[]): Promise<T[]> =>
    withSqliteLock("write", () => batchImpl<T>(stmts));
  const execute = (query: any) =>
    withSqliteLock("write", () => executeImpl(query));
  const queryRaw = (query: any) =>
    withSqliteLock("shared", () => queryRawImpl(query));

  return {
    getOperators,
    getColumns,
    getColumn,
    findMany,
    findFirst,
    insert,
    insertResult,
    insertMany,
    update,
    updateResult,
    delete: deleteFn,
    deleteResult,
    capabilities,
    queryRaw,
    guardStatement,
    guardCleanupStatement,
    count,
    transaction,
    batch,
    supportsBatch,
    parentIdExpression,
    insertStmt,
    insertManyStmt,
    updateStmt,
    deleteStmt,
    getColumnNames,
    getDb,
    getSql,
    getDialect,
    execute,
  };
}
