/**
 * Shared raw-SQL plumbing for the kernel table adapters (idempotency,
 * naming counter, write guard). Internal: not part of the public API.
 *
 * Adapters accept the same executor shapes everywhere:
 * - a Honocube adapter (`queryRaw`, preferred, or `execute`),
 * - a Drizzle db (`all`/`run`/`execute`, per dialect), or
 * - a D1-shaped binding (`prepare(sql).bind(...params).all()`).
 * A getter returning any of these (sync or async) is also accepted,
 * for deployments where the handle is only reachable lazily.
 *
 * Statements are built once in two forms from a single source:
 * placeholder text + params (for D1 `prepare/bind`) and a Drizzle
 * `sql` object with values bound via `param()` (for adapter/Drizzle
 * executors — a bare string interpolation would splice, not bind).
 * Only validated, quoted identifiers are spliced; every value is bound.
 */
import { getTableName, param, sql } from "drizzle-orm";
import {
  applyTablePrefix,
  assertSqlIdentifier,
  createColumnMapper,
  type ColumnMapping,
  type ColumnTransforms,
  type TableDialect,
} from "@honocube/contracts";

export interface TableExecutor {
  prepare?: (sqlText: string) => any;
  queryRaw?: (query: unknown) => Promise<any> | any;
  all?: (query: unknown) => Promise<any> | any;
  run?: (query: unknown) => Promise<any> | any;
  execute?: (query: unknown) => Promise<any> | any;
}

export type TableExecutorInput =
  | TableExecutor
  | (() => TableExecutor | Promise<TableExecutor>);

/** Raw SQL fragment spliced into a statement (never a bound value). */
export class RawSql {
  constructor(readonly text: string) {}
}

const QUOTE: Record<TableDialect, string> = {
  postgresql: '"',
  sqlite: '"',
  mysql: "`",
};

/** Validated, quoted identifier fragment for splicing into raw SQL. */
export function ident(dialect: TableDialect, name: string): RawSql {
  assertSqlIdentifier(name, "column");
  const q = QUOTE[dialect];
  return new RawSql(`${q}${name}${q}`);
}

export interface Statement {
  text: string;
  params: unknown[];
  drizzle: unknown;
}

/**
 * Builds one statement in both forms. Placeholders are `?` for
 * sqlite/mysql and `$1..$n` for postgresql in the text form; the
 * Drizzle form binds through `param()` and lets the driver render
 * its own placeholders.
 */
export function buildStatement(
  dialect: TableDialect,
  strings: TemplateStringsArray,
  ...values: unknown[]
): Statement {
  let text = strings[0] ?? "";
  const params: unknown[] = [];
  const chunks: any[] = [sql.raw(text)];
  values.forEach((value, i) => {
    if (value instanceof RawSql) {
      text += value.text;
      chunks.push(sql.raw(value.text));
    } else if (
      value &&
      typeof value === "object" &&
      typeof (value as Statement).text === "string" &&
      Array.isArray((value as Statement).params) &&
      "drizzle" in (value as Statement)
    ) {
      // Nested statement fragment: splice its text (renumbering
      // PostgreSQL placeholders), merge params, join Drizzle chunks.
      const fragment = value as Statement;
      const offset = params.length;
      text +=
        dialect === "postgresql"
          ? fragment.text.replace(
              /\$(\d+)/g,
              (_, n: string) => `$${offset + Number(n)}`
            )
          : fragment.text;
      params.push(...fragment.params);
      chunks.push(fragment.drizzle);
    } else {
      params.push(value ?? null);
      text += dialect === "postgresql" ? `$${params.length}` : "?";
      chunks.push(param(value ?? null));
    }
    const tail = strings[i + 1] ?? "";
    text += tail;
    chunks.push(sql.raw(tail));
  });
  return { text, params, drizzle: sql.join(chunks, sql``) };
}

/** Curried statement builder bound to one dialect. */
export function statementBuilder(dialect: TableDialect) {
  return (strings: TemplateStringsArray, ...values: unknown[]): Statement =>
    buildStatement(dialect, strings, ...values);
}

export interface ExecResult {
  rows: any[];
  changes: number | null;
  /** MySQL packet insertId (LAST_INSERT_ID), when the driver surfaces it. */
  insertId: number | null;
}

/**
 * Normalizes adapter/Drizzle/D1/MySQL result packets to rows +
 * affected count. MySQL packets carry `affectedRows`/`insertId`;
 * D1 carries `meta.changes`; libSQL carries `rowsAffected`.
 */
export function normalizeExecResult(raw: any): ExecResult {
  if (Array.isArray(raw)) {
    // Drizzle/mysql2 resolves every statement to a [result, fields]
    // tuple: [rows, fields] for selects, [ResultSetHeader, fields]
    // for writes. The header must not be mistaken for rows — doing
    // so made every MySQL mutation look landed (rows.length === 2)
    // and cleanup counts read as 2 (live-MySQL verified).
    if (raw.length === 2 && Array.isArray(raw[0]) && Array.isArray(raw[1])) {
      return { rows: raw[0], changes: null, insertId: null };
    }
    const head = raw[0];
    if (
      raw.length === 2 &&
      head !== null &&
      typeof head === "object" &&
      !Array.isArray(head) &&
      (typeof head.affectedRows === "number" ||
        typeof head.insertId === "number") &&
      (raw[1] === undefined || Array.isArray(raw[1]))
    ) {
      return {
        rows: [],
        changes:
          typeof head.affectedRows === "number" ? head.affectedRows : null,
        insertId: typeof head.insertId === "number" ? head.insertId : null,
      };
    }
    return { rows: raw, changes: null, insertId: null };
  }
  if (raw == null) return { rows: [], changes: null, insertId: null };
  const changes =
    typeof raw.meta?.changes === "number" ? raw.meta.changes
    : typeof raw.rowsAffected === "number" ? raw.rowsAffected
    : typeof raw.affectedRows === "number" ? raw.affectedRows
    : typeof raw.changes === "number" ? raw.changes
    : null;
  const insertId =
    typeof raw.insertId === "number" ? raw.insertId : null;
  if (Array.isArray(raw.results)) return { rows: raw.results, changes, insertId };
  if (Array.isArray(raw.rows)) return { rows: raw.rows, changes, insertId };
  return { rows: changes === null ? [raw] : [], changes, insertId };
}

/** A mutation landed when RETURNING produced a row or the packet reports changes. */
export function landed(result: ExecResult): boolean {
  return result.rows.length > 0 || (result.changes ?? 0) > 0;
}

function assertExecutor(candidate: any, owner: string): TableExecutor {
  if (
    !candidate ||
    (typeof candidate.prepare !== "function" &&
      typeof candidate.queryRaw !== "function" &&
      typeof candidate.all !== "function" &&
      typeof candidate.run !== "function" &&
      typeof candidate.execute !== "function")
  ) {
    throw new Error(
      `${owner} executor must be a Honocube adapter (queryRaw/execute), ` +
        `a Drizzle db (all/run/execute), or a D1-shaped binding (prepare/bind).`
    );
  }
  return candidate;
}

/** Validates a non-getter executor eagerly, at adapter construction. */
export function assertExecutorInput(
  executor: TableExecutorInput,
  owner: string
): void {
  if (typeof executor !== "function") assertExecutor(executor, owner);
}

export async function execStatement(
  executor: TableExecutorInput,
  stmt: Statement,
  owner: string
): Promise<ExecResult> {
  const resolved = assertExecutor(
    typeof executor === "function" ? await executor() : executor,
    owner
  );
  if (typeof resolved.prepare === "function") {
    const prepared = resolved.prepare(stmt.text);
    const hasBind = typeof prepared?.bind === "function";
    const bound = hasBind ? prepared.bind(...stmt.params) : prepared;
    const args = hasBind ? [] : stmt.params;
    if (typeof bound?.all === "function") {
      return normalizeExecResult(await bound.all(...args));
    }
    if (typeof bound?.run === "function") {
      return normalizeExecResult(await bound.run(...args));
    }
    throw new Error(
      `${owner}: D1-shaped executor prepare(sql).bind(...params) must expose all() or run().`
    );
  }
  const run =
    resolved.queryRaw ?? resolved.all ?? resolved.run ?? resolved.execute;
  return normalizeExecResult(await run!.call(resolved, stmt.drizzle));
}

// ---------------------------------------------------------------------------
// Table shape resolution (table object + mapping, or legacy name string)
// ---------------------------------------------------------------------------

export interface ResolvedTableShape<TField extends string> {
  tableName: string;
  /** Validated SQL column name for a canonical field. */
  sqlName(field: TField): string;
  /** Quoted identifier fragment for a canonical field's column. */
  columnIdent(field: TField): RawSql;
  /** Quoted identifier fragment for the table itself. */
  tableIdent: RawSql;
  /** Applies `toDb` transformers to canonical-field-keyed values. */
  toDbValues(
    values: Partial<Record<TField, unknown>>
  ): Partial<Record<TField, unknown>>;
  /** Applies `fromDb` transformers to a raw row keyed by SQL name. */
  fromDbRow(row: Record<string, unknown>): Record<string, unknown>;
}

export interface TableShapeOptions<TField extends string> {
  /** Table object (typed/mapped path) or plain table name (canonical shape). */
  table?: string | Record<string, any>;
  /**
   * Optional prefix for the default/string table name (default: none).
   * Ignored for a table object — that table is the developer's own.
   */
  tablePrefix?: string;
  columns?: ColumnMapping<TField>;
  transforms?: ColumnTransforms<TField>;
}

/**
 * Resolves an adapter's table shape. With a table object, columns are
 * validated through the contracts mapper (renamed properties via
 * `columns`); with a name string (or the default), the canonical SQL
 * column names are assumed — mapping renamed columns requires the
 * table object so the mapping can be validated at construction.
 */
export function resolveTableShape<TField extends string>(
  dialect: TableDialect,
  owner: string,
  fields: readonly TField[],
  canonicalSqlNames: Record<TField, string>,
  defaultTableName: string,
  options: TableShapeOptions<TField> = {}
): ResolvedTableShape<TField> {
  const transforms = options.transforms;
  let tableName: string;
  let sqlNames: Record<TField, string>;

  if (options.table && typeof options.table === "object") {
    const mapper = createColumnMapper({
      table: options.table,
      fields,
      columns: options.columns,
      owner,
    });
    tableName = assertSqlIdentifier(getTableName(options.table as any));
    sqlNames = Object.fromEntries(
      fields.map((field) => [field, mapper.sqlName(field)])
    ) as Record<TField, string>;
  } else {
    if (options.columns && Object.keys(options.columns).length > 0) {
      throw new Error(
        `${owner}: the \`columns\` mapping requires the table object ` +
          `(pass \`table: yourTable\`), so renamed columns can be validated. ` +
          `A table name string assumes the canonical column names.`
      );
    }
    tableName = applyTablePrefix(
      options.tablePrefix,
      typeof options.table === "string" ? options.table : defaultTableName
    );
    sqlNames = { ...canonicalSqlNames };
  }

  return {
    tableName,
    sqlName: (field) => sqlNames[field],
    columnIdent: (field) => ident(dialect, sqlNames[field]),
    tableIdent: ident(dialect, tableName),
    toDbValues(values) {
      const out: Partial<Record<TField, unknown>> = {};
      for (const field of fields) {
        if (!(field in values)) continue;
        const transform = transforms?.[field]?.toDb;
        out[field] = transform ? transform(values[field]) : values[field];
      }
      return out;
    },
    fromDbRow(row) {
      const out: Record<string, unknown> = { ...row };
      for (const field of fields) {
        const name = sqlNames[field];
        if (!(name in out)) continue;
        const transform = transforms?.[field]?.fromDb;
        if (transform) out[name] = transform(out[name]);
      }
      return out;
    },
  };
}
