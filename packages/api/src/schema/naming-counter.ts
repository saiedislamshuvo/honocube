/**
 * Reference naming-counter adapters (table-ports Phase 1): table-object
 * implementations of the contracts `NamingSeriesCounter` port for
 * every dialect, with column mapping for existing renamed tables.
 *
 * Allocation is one atomic statement keyed by (tenant, series):
 * `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` on SQLite/D1 and
 * PostgreSQL, `INSERT ... ON DUPLICATE KEY UPDATE value =
 * LAST_INSERT_ID(value + 1)` on MySQL (the allocated value rides the
 * statement packet's insertId; drivers that do not surface it must
 * supply a custom counter port). Concurrent creates can never receive
 * the same number; a failed write may leave a gap, never a duplicate.
 *
 * When the kernel passes its transaction adapter as `request.tx`,
 * allocation runs through it so the counter joins the write's
 * transaction/batch; otherwise the adapter's own executor is used.
 *
 * The table must already exist — declare it with the dialect factory
 * (`declareSqliteNamingCounterTable` / `declarePostgresNamingCounterTable`
 * / `declareMysqlNamingCounterTable`), copy the gist from the
 * feature-tables guide, or pass your own table object with a `columns`
 * mapping. Seed the floor from the numeric maximum already issued
 * (including trashed rows) before first use; `seed` never lowers it.
 */
import type {
  ColumnMapping,
  ColumnTransforms,
  NamingCounterRequest,
  NamingSeriesCounter,
  TableAdapterOptions,
  TableDialect,
} from "@honocube/contracts";
import {
  assertExecutorInput,
  execStatement,
  resolveTableShape,
  statementBuilder,
  type ResolvedTableShape,
  type TableExecutor,
  type TableExecutorInput,
} from "./table-executor.js";

export type NamingCounterField = "tenantId" | "series" | "value";

export const NAMING_COUNTER_FIELDS: readonly NamingCounterField[] = [
  "tenantId",
  "series",
  "value",
];

const CANONICAL_SQL_NAMES: Record<NamingCounterField, string> = {
  tenantId: "tenant_id",
  series: "series",
  value: "value",
};

export interface NamingCounterOptions<TTable = any> {
  /**
   * Your table object (typed path; enables `columns` mapping), or a
   * plain table name assuming canonical column names.
   * Default `naming_counters`.
   */
  table?: string | TTable;
  /** Canonical field -> JS property name on `table`, for renamed columns. */
  columns?: ColumnMapping<NamingCounterField>;
  /** Optional prefix for the default/string table name. Default: none. */
  tablePrefix?: string;
  /** Per-field value transformers for differing storage shapes. */
  transforms?: ColumnTransforms<NamingCounterField>;
}

/** Options-object form: `{ db, table, columns, transforms }`. */
export interface NamingCounterAdapterOptions<TDb = any, TTable = any>
  extends Omit<TableAdapterOptions<TDb, TTable, NamingCounterField>, "table"> {
  table?: string | TTable;
}

export interface NamingCounter extends NamingSeriesCounter {
  /**
   * Raises the counter floor for one (tenant, series). Never lowers an
   * existing counter, so re-running a seed cannot cause number reuse.
   * `series` is the stored series key (resolved prefix, plus suffix
   * when the pattern has one — see `NamingCounterRequest.seriesKey`).
   */
  seed(seed: {
    tenantId?: string;
    series: string;
    value: number;
  }): Promise<void>;
}

export function resolveNamingCounterShape(
  dialect: TableDialect,
  options: NamingCounterOptions = {}
): ResolvedTableShape<NamingCounterField> {
  return resolveTableShape(
    dialect,
    `${dialect} naming counter`,
    NAMING_COUNTER_FIELDS,
    CANONICAL_SQL_NAMES,
    "naming_counters",
    options
  );
}

/**
 * One atomic allocation against a resolved table shape. Shared by the
 * reference adapters and the kernel's default counter-table path.
 */
export async function allocateNamingCounterValue(
  dialect: TableDialect,
  executor: TableExecutorInput,
  shape: ResolvedTableShape<NamingCounterField>,
  tenantKey: string,
  seriesKey: string
): Promise<number> {
  const stmt = statementBuilder(dialect);
  const T = shape.tableIdent;
  const col = (field: NamingCounterField) => shape.columnIdent(field);
  const owner = `${dialect} naming counter`;
  if (dialect === "mysql") {
    const { rows, insertId } = await execStatement(
      executor,
      stmt`
        insert into ${T} (${col("tenantId")}, ${col("series")}, ${col("value")})
        values (${tenantKey}, ${seriesKey}, last_insert_id(1))
        on duplicate key update ${col("value")} = last_insert_id(${col("value")} + 1)`,
      owner
    );
    const packet: any = Array.isArray(rows) ? rows[0] : rows;
    const value = Number(insertId ?? packet?.insertId ?? packet?.value);
    if (!Number.isFinite(value) || value < 1) {
      throw new Error(
        "MySQL naming counter allocation did not return a value via LAST_INSERT_ID. " +
          "Supply a custom namingSeries.counter for this driver."
      );
    }
    return value;
  }
  const { rows } = await execStatement(
    executor,
    stmt`
      insert into ${T} (${col("tenantId")}, ${col("series")}, ${col("value")})
      values (${tenantKey}, ${seriesKey}, 1)
      on conflict (${col("tenantId")}, ${col("series")})
      do update set ${col("value")} = ${T}.${col("value")} + 1
      returning ${col("value")}`,
    owner
  );
  const value = Number(rows?.[0]?.[shape.sqlName("value")] ?? rows?.[0]?.value);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error("Naming counter allocation returned no value.");
  }
  return value;
}

export function createSqlNamingCounter(
  dialect: TableDialect,
  executor: TableExecutorInput,
  options: NamingCounterOptions = {}
): NamingCounter {
  const owner = `${dialect} naming counter`;
  assertExecutorInput(executor, owner);
  const shape = resolveNamingCounterShape(dialect, options);
  const stmt = statementBuilder(dialect);
  const T = shape.tableIdent;
  const col = (field: NamingCounterField) => shape.columnIdent(field);

  return {
    async getNext(request: NamingCounterRequest) {
      // Join the kernel write's transaction when one is handed over;
      // the counter increment must commit/roll back with the document.
      const tx = request.tx as TableExecutor | undefined;
      const target =
        tx && (typeof tx.queryRaw === "function" || typeof tx.execute === "function")
          ? tx
          : executor;
      return allocateNamingCounterValue(
        dialect,
        target,
        shape,
        request.tenantId ?? "",
        request.seriesKey
      );
    },

    async seed(seed) {
      const tenantId = seed.tenantId ?? "";
      if (dialect === "mysql") {
        await execStatement(
          executor,
          stmt`
            insert into ${T} (${col("tenantId")}, ${col("series")}, ${col("value")})
            values (${tenantId}, ${seed.series}, ${seed.value})
            on duplicate key update ${col("value")} = greatest(${col("value")}, ${seed.value})`,
          owner
        );
        return;
      }
      await execStatement(
        executor,
        stmt`
          insert into ${T} (${col("tenantId")}, ${col("series")}, ${col("value")})
          values (${tenantId}, ${seed.series}, ${seed.value})
          on conflict (${col("tenantId")}, ${col("series")})
          do update set ${col("value")} =
            case when ${T}.${col("value")} < excluded.${col("value")}
              then excluded.${col("value")} else ${T}.${col("value")} end`,
        owner
      );
    },
  };
}

/** Normalizes `(executor, options)` and `({ db, ... })` call shapes. */
export function normalizeNamingCounterArgs(
  executorOrOptions: TableExecutorInput | NamingCounterAdapterOptions,
  options: NamingCounterOptions = {}
): { executor: TableExecutorInput; options: NamingCounterOptions } {
  if (
    executorOrOptions &&
    typeof executorOrOptions === "object" &&
    "db" in executorOrOptions
  ) {
    const { db, ...rest } = executorOrOptions as NamingCounterAdapterOptions;
    return { executor: db as TableExecutor, options: { ...rest, ...options } };
  }
  return { executor: executorOrOptions as TableExecutorInput, options };
}
