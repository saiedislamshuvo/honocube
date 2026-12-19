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
   * Driver identity when it cannot be inferred from the db object
   * ("d1" | "libsql" | "better-sqlite3" | "neon-http" | "postgres-js" |
   * "node-postgres" | "mysql2"). Drives capabilities(): D1 and neon-http
   * batch atomically but have no interactive transactions.
   */
  driver?: string;
  /** Internal: resolved dialect/driver carried into transaction adapters. */
  _resolved?: { dialect: DrizzleDialect; driver: string };
}

const BATCH_ONLY_DRIVERS = new Set(["d1", "neon-http", "sqlite-proxy"]);
// Synchronous drivers: their transaction callback must not await —
// the driver commits when the callback returns, so async imperative
// logic (the transactional posting hook) cannot run inside it.
const SYNC_DRIVERS = new Set(["better-sqlite3", "bun-sqlite", "sql-js"]);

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

  const driver: string =
    options.driver ?? options._resolved?.driver ?? (() => {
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
      if (/PostgresJs/.test(names)) return "postgres-js";
      if (/NodePg/.test(names)) return "node-postgres";
      if (/MySql2/.test(names)) return "mysql2";
      if (/SQLiteProxy/.test(names)) return "sqlite-proxy";
      return dialect === "mysql" ? "mysql2" : dialect === "postgresql" ? "postgres" : "sqlite";
    })();

  const capabilities = (): AdapterCapabilities => ({
    dialect,
    driver,
    batch: typeof db?.batch === "function",
    interactiveTransaction: !BATCH_ONLY_DRIVERS.has(driver),
    asyncInteractiveTransaction:
      !BATCH_ONLY_DRIVERS.has(driver) && !SYNC_DRIVERS.has(driver),
    returning: dialect !== "mysql",
    // Bind-parameter budget for multi-row INSERT chunking. D1 caps a
    // statement at 100 parameters; modern SQLite at 32766;
    // PostgreSQL/MySQL prepared statements at 65535.
    maxParams: driver === "d1" ? 100 : dialect === "sqlite" ? 32766 : 65535,
  });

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

  const findMany = async (table: any, options: FindManyOptions): Promise<unknown[]> => {
    const dbInstance = getDbInstance(options);

    // 1. Try Relational Query API first
    if (options.queryKey && dbInstance.query?.[options.queryKey]) {
      const relOptions: any = {
        where: options.where,
        limit: options.limit,
        offset: options.offset,
        with: options.with,
      };

      if (options.orderBy) {
        const orderList = Array.isArray(options.orderBy) ? options.orderBy : [options.orderBy];
        relOptions.orderBy = (cols: any) => 
          orderList.map((item: any) => {
            if (item?.raw || item?.sql) {
              const expr = item.raw || item.sql;
              return item.direction === "desc" ? desc(expr) : asc(expr);
            }
            const { field, direction } = item;
            return direction === "desc" ? desc(cols[field]) : asc(cols[field]);
          }).filter(Boolean);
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
      const clauses = orderList
        .map((item: any) => {
          if (item?.raw || item?.sql) {
            const expr = item.raw || item.sql;
            return item.direction === "desc" ? desc(expr) : asc(expr);
          }
          const { field, direction } = item;
          const column = table[field];
          return column ? (direction === "desc" ? desc(column) : asc(column)) : undefined;
        })
        .filter(Boolean);
      if (clauses.length > 0) {
        query.orderBy(...clauses);
      }
    }

    if (options.limit) query.limit(options.limit);
    if (options.offset) query.offset(options.offset);

    return await query;
  };

  const findFirst = async (table: any, options: FindFirstOptions): Promise<unknown | null> => {
    const dbInstance = getDbInstance(options);

    if (options.queryKey && dbInstance.query?.[options.queryKey]) {
      const relOptions: any = {
        where: options.where,
        with: options.with
      };
      if (options.orderBy) {
        const orderList = Array.isArray(options.orderBy) ? options.orderBy : [options.orderBy];
        relOptions.orderBy = (cols: any) => 
          orderList.map((item: any) => {
            if (item?.raw || item?.sql) {
              const expr = item.raw || item.sql;
              return item.direction === "desc" ? desc(expr) : asc(expr);
            }
            const { field, direction } = item;
            return direction === "desc" ? desc(cols[field]) : asc(cols[field]);
          }).filter(Boolean);
      }
      return await dbInstance.query[options.queryKey].findFirst(relOptions);
    }

    const results = await findMany(table, { ...options, limit: 1 });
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

  const insertResult = async (table: any, data: unknown): Promise<WriteResult> => {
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
      const record = await findFirst(table, {
        where: (cols: any, { eq: eqOp }: any) => eqOp(cols.id, lookupId),
      });
      return { record, affectedRows: packet.affectedRows || 1, insertId: lookupId };
    }
    const raw = await db.insert(table).values(data).returning();
    return normalizeWriteResult(raw);
  };

  const insert = async (table: any, data: unknown): Promise<unknown> =>
    (await insertResult(table, data)).record;

  /**
   * Multi-row INSERT (imperative path): one statement for every row.
   * Returning dialects yield the written rows directly. MySQL has no
   * RETURNING, so the kernel only routes client-id rows here and the
   * written rows are re-read by those ids in one SELECT — generated
   * ids are never guessed from `insertId` contiguity.
   */
  const insertMany = async (table: any, rows: unknown[]): Promise<unknown[]> => {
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
      return findMany(table, {
        where: (cols: any, { inArray: inArrayOp }: any) => inArrayOp(cols.id, clientIds),
      });
    }
    return db.insert(table).values(rows).returning();
  };

  const updateResult = async (table: any, id: string | number, data: any, where?: unknown): Promise<WriteResult> => {
    const condition = composedWhere(table, id, where);
    if (dialect === "mysql") {
      const raw = await db.update(table).set(data).where(condition);
      const packet = normalizeWriteResult(raw);
      if (packet.affectedRows === 0) {
        // CAS miss. The packet is truthy; treating it as the record
        // silently passed OCC/workflow checks (H4).
        return { record: null, affectedRows: 0 };
      }
      // Re-select by id only (not the CAS predicate, which the update
      // itself may have just invalidated, e.g. version bump).
      const record = await findFirst(table, {
        where: (cols: any, { eq: eqOp }: any) => eqOp(cols.id, id),
      });
      return { record, affectedRows: packet.affectedRows };
    }
    const raw = await db.update(table).set(data).where(condition).returning();
    return normalizeWriteResult(raw);
  };

  const update = async (table: any, id: string | number, data: any, where?: unknown): Promise<unknown> =>
    (await updateResult(table, id, data, where)).record;

  const deleteResult = async (table: any, id: string | number, _permanent = false, where?: unknown): Promise<WriteResult> => {
    const condition = composedWhere(table, id, where, "deletion");
    const raw = dialect === "mysql"
      ? await db.delete(table).where(condition)
      : await db.delete(table).where(condition).returning();
    return normalizeWriteResult(raw);
  };

  const deleteFn = async (table: any, id: string | number, permanent = false, where?: unknown): Promise<WriteResult> =>
    deleteResult(table, id, permanent, where);

  const count = async (table: any, where?: unknown): Promise<number> => {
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

  const transaction = async <T>(cb: (tx: DatabaseAdapter<unknown, unknown, unknown>) => Promise<T>): Promise<T> => {
    // Fail fast (P0.6): batch-only drivers declare
    // interactiveTransaction: false in capabilities(); honour that
    // here instead of issuing BEGIN/COMMIT statements D1 cannot make
    // atomic across requests.
    if (BATCH_ONLY_DRIVERS.has(driver)) {
      const error = new Error(
        `[INTERACTIVE_TRANSACTION_UNSUPPORTED] Driver "${driver}" has no ` +
        `interactive transactions; use batch() for atomic multi-statement ` +
        `writes (with client-generated ids for nested creates), or a driver ` +
        `with interactive transactions such as libSQL.`
      ) as Error & { code: string };
      error.code = "INTERACTIVE_TRANSACTION_UNSUPPORTED";
      throw error;
    }
    return await db.transaction(async (tx: any) => {
      const txAdapter = createDrizzleAdapter(tx, { dialect, schema: globalSchema, _resolved: { dialect, driver } });
      return await cb(txAdapter);
    });
  };

  const batch = async <T = any>(stmts: any[]): Promise<T[]> => {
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
    if (typeof db.run === "function") return db.run(query);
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
    guardTable: string,
    token: string,
    checks: Array<{ table: any; id: string | number; predicate?: unknown }>
  ): any => {
    const tableName = assertIdentifier(guardTable);
    const conditions = checks.map((check) => {
      const condition = composedWhere(check.table, check.id, check.predicate);
      return sql`exists (select 1 from ${check.table} where ${condition})`;
    });
    const allMatch = conditions.length > 0
      ? sql.join(conditions, sql` and `)
      : sql`1 = 1`;
    return rawStatement(
      sql`insert into ${sql.identifier(tableName)} (id, ok) select ${token}, case when ${allMatch} then 1 else 0 end`
    );
  };

  const guardCleanupStatement = (guardTable: string, token: string): any => {
    const tableName = assertIdentifier(guardTable);
    return rawStatement(
      sql`delete from ${sql.identifier(tableName)} where id = ${token}`
    );
  };

  const getColumnNames = (table: any): string[] => {
    return Object.keys(getTableColumns(table));
  };

  const getDb = (): any => db;

  const getSql = (): any => sql;

  const getDialect = (): DrizzleDialect => resolveDialect();

  const execute = async (query: any): Promise<any> => {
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
  const queryRaw = async (query: any): Promise<any[]> => {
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
