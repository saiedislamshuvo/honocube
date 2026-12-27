/**
 * Table-adapter conventions (table-ports pattern, Phase 0).
 *
 * Every table-owning feature follows one shape: a typed port, a
 * copy-paste schema gist per dialect, a reference Drizzle adapter that
 * accepts the developer's own table object, and this column-mapping
 * building block so an existing table with different JS property names
 * works without implementing the whole port:
 *
 *   createXStore({ db, table: myTable, columns: { tenantId: "orgId" } })
 *
 * `columns` maps a canonical field name (the port's vocabulary) to the
 * JS property name on the developer's Drizzle table. Unmapped fields
 * use their canonical name. Optional per-field value transformers
 * cover storage-shape differences (JSON text vs native JSON, epoch ms
 * vs Date, boolean vs 0/1) without forking the adapter.
 *
 * This module is pure and dependency-free on purpose: it lives in
 * contracts so plugin packages can use it without depending on the
 * kernel (`@honocube/api`), and the kernel can use it without a new
 * dependency. It never imports Drizzle — a "column" here is any object
 * with a string `name` (the SQL column name), which is exactly what a
 * Drizzle column exposes.
 */

import { normalizeDecimal, type DecimalInput, type DecimalString } from "./decimal.js";

export type TableDialect = "postgresql" | "mysql" | "sqlite";

/** Canonical field name -> JS property name on the developer's table. */
export type ColumnMapping<TField extends string> = Partial<Record<TField, string>>;

/** Storage-shape conversion for one field, in either direction. */
export interface ColumnTransform {
  /** Canonical value -> value written to the column. */
  toDb?: (value: any) => unknown;
  /** Raw column value -> canonical value. */
  fromDb?: (value: any) => any;
}

export type ColumnTransforms<TField extends string> = Partial<
  Record<TField, ColumnTransform>
>;

/**
 * Options every reference table adapter accepts. `TTable` is the
 * developer's Drizzle table object, preserved as a generic so a
 * mismatched table is a compile error at the call site when the
 * adapter constrains it, and `columns`/`transforms` adapt an existing
 * table whose property names or storage shapes differ.
 */
export interface TableAdapterOptions<
  TDb,
  TTable,
  TField extends string = string,
> {
  /** Drizzle database instance (the dialect the table was declared for). */
  db: TDb;
  /** The developer's table object (factory-declared or their own). */
  table: TTable;
  /** Canonical field -> JS property name on `table`, for renamed columns. */
  columns?: ColumnMapping<TField>;
  /** Per-field value transformers for differing storage shapes. */
  transforms?: ColumnTransforms<TField>;
}

const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Validates a plain SQL identifier (table or column name) before it is
 * spliced into raw SQL. Values are always bound parameters; identifiers
 * cannot be bound, so anything that is not a plain identifier is a
 * loud configuration error, never silently quoted-and-hoped.
 */
export function assertSqlIdentifier(name: string, kind = "table"): string {
  if (typeof name !== "string" || !SQL_IDENTIFIER.test(name)) {
    throw new Error(
      `Invalid ${kind} name "${String(name)}": expected a plain SQL identifier.`
    );
  }
  return name;
}

/**
 * Optional prefix for Honocube-owned system/package tables. Default is
 * NO prefix (`audit_logs`, `idempotency_keys`, …): the developer owns
 * the database, so no brand is forced into it. A developer who wants
 * system tables grouped (or must avoid a name collision) sets e.g.
 * `tablePrefix: "app_"` and every `declare*Table` factory / store
 * default applies it consistently. Developer-named tables passed
 * explicitly are never renamed unless a prefix is also given, and a
 * name that already carries the prefix is not double-prefixed.
 */
export interface TableNameOptions {
  tablePrefix?: string;
}

/** Apply an optional table prefix to a plain table name. */
export function applyTablePrefix(
  tablePrefix: string | undefined,
  name: string
): string {
  assertSqlIdentifier(name);
  if (!tablePrefix) return name;
  if (!SQL_IDENTIFIER.test(tablePrefix)) {
    throw new Error(
      `Invalid tablePrefix "${String(tablePrefix)}": expected a plain SQL identifier prefix such as "app_".`
    );
  }
  return name.startsWith(tablePrefix) ? name : `${tablePrefix}${name}`;
}

/**
 * Resolve a `declare*Table` factory argument: no argument (default
 * name), a custom name, `{ tablePrefix }` (default name + prefix), or
 * a custom name plus `{ tablePrefix }`.
 */
export function resolveTableName(
  defaultName: string,
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
): string {
  const name =
    typeof nameOrOptions === "string" ? nameOrOptions : defaultName;
  const prefix =
    options?.tablePrefix ??
    (typeof nameOrOptions === "object" ? nameOrOptions.tablePrefix : undefined);
  return applyTablePrefix(prefix, name);
}

/** Minimal structural shape of a Drizzle column. */
export interface TableColumnLike {
  name: string;
}

export interface ColumnMapper<TField extends string> {
  /** Canonical fields this mapper was built for, in declared order. */
  readonly fields: readonly TField[];
  /** Whether the table actually has a column for this field. */
  has(field: TField): boolean;
  /** JS property name on the table for a canonical field. */
  property(field: TField): string;
  /** The table's column object for a canonical field. */
  column(field: TField): TableColumnLike & Record<string, any>;
  /** Validated SQL column name for a canonical field (for raw SQL). */
  sqlName(field: TField): string;
  /**
   * Canonical record -> insert/update values keyed by JS property name
   * (the shape Drizzle's insert/update builders expect), with `toDb`
   * transformers applied. Fields absent from the record stay absent.
   */
  toDbValues(
    record: Partial<Record<TField, unknown>>
  ): Record<string, unknown>;
  /**
   * Database row -> canonical record. Accepts rows keyed by JS property
   * name (Drizzle select) or by SQL column name (raw SQL), applying
   * `fromDb` transformers. Fields absent from the row stay absent.
   */
  fromDbRow(
    row: Record<string, unknown>
  ): Partial<Record<TField, unknown>>;
}

export interface ColumnMapperOptions<TField extends string> {
  /** The developer's Drizzle table object. */
  table: Record<string, any>;
  /** Canonical fields the adapter needs, in declared order. */
  fields: readonly TField[];
  /**
   * Fields the adapter uses when present but tolerates absent (legacy
   * tables predating a column). An optional field the developer maps
   * explicitly via `columns` becomes required — a mapping pointing at
   * a missing property is a configuration error, not a legacy table.
   */
  optionalFields?: readonly TField[];
  /** Canonical field -> JS property name on `table`, for renamed columns. */
  columns?: ColumnMapping<TField>;
  /** Per-field value transformers for differing storage shapes. */
  transforms?: ColumnTransforms<TField>;
  /** Adapter name used in error messages, e.g. "audit log store". */
  owner?: string;
}

/**
 * Builds (and validates) the column mapping for one adapter instance.
 * Fails fast at construction — not at first query — when the table is
 * missing a required column, a mapping points at a property that is
 * not a column, two canonical fields map to the same property, or a
 * SQL column name is not a plain identifier.
 */
export function createColumnMapper<TField extends string>(
  options: ColumnMapperOptions<TField>
): ColumnMapper<TField> {
  const { table, columns, transforms } = options;
  const optional = new Set<TField>(
    (options.optionalFields ?? []).filter((field) => !columns?.[field])
  );
  const fields = options.fields.filter((field) => {
    if (!optional.has(field)) return true;
    const column = table[columns?.[field] ?? field];
    return Boolean(
      column && typeof column === "object" && typeof column.name === "string"
    );
  });
  const owner = options.owner ?? "table adapter";
  if (!table || typeof table !== "object") {
    throw new Error(`${owner}: a Drizzle table object is required.`);
  }

  const properties = new Map<TField, string>();
  const seen = new Map<string, TField>();
  const missing: string[] = [];
  for (const field of fields) {
    const property = columns?.[field] ?? field;
    const column = table[property];
    if (!column || typeof column !== "object" || typeof column.name !== "string") {
      missing.push(
        property === field ? field : `${field} (mapped to "${property}")`
      );
      continue;
    }
    const clash = seen.get(property);
    if (clash !== undefined) {
      throw new Error(
        `${owner}: fields "${clash}" and "${field}" both map to table property "${property}". ` +
          `Each canonical field needs its own column.`
      );
    }
    seen.set(property, field);
    assertSqlIdentifier(column.name, "column");
    properties.set(field, property);
  }
  if (missing.length > 0) {
    const available = Object.keys(table).filter(
      (key) =>
        table[key] &&
        typeof table[key] === "object" &&
        typeof table[key].name === "string"
    );
    throw new Error(
      `${owner}: table is missing required column(s): ${missing.join(", ")}. ` +
        `Available columns: ${available.join(", ") || "(none)"}. ` +
        `Declare the table with the shipped schema factory/gist, or map ` +
        `existing columns with the \`columns\` option.`
    );
  }

  const propertyOf = (field: TField): string => {
    const property = properties.get(field);
    if (property === undefined) {
      throw new Error(`${owner}: unknown field "${field}".`);
    }
    return property;
  };

  return {
    fields,
    has: (field) => properties.has(field),
    property: propertyOf,
    column(field) {
      return table[propertyOf(field)];
    },
    sqlName(field) {
      return table[propertyOf(field)].name;
    },
    toDbValues(record) {
      const values: Record<string, unknown> = {};
      for (const field of fields) {
        if (!(field in record)) continue;
        const transform = transforms?.[field]?.toDb;
        values[propertyOf(field)] = transform
          ? transform(record[field])
          : record[field];
      }
      return values;
    },
    fromDbRow(row) {
      const record: Partial<Record<TField, unknown>> = {};
      for (const field of fields) {
        const property = propertyOf(field);
        const sqlName = table[property].name;
        let value: unknown;
        if (property in row) value = row[property];
        else if (sqlName in row) value = row[sqlName];
        else continue;
        const transform = transforms?.[field]?.fromDb;
        record[field] = transform ? transform(value) : value;
      }
      return record;
    },
  };
}

/**
 * Column-shape helpers (table-ports Phase 2).
 *
 * Reference adapters shape values by the *actual column* the developer
 * declared, not by an assumed dialect: the same adapter serves a
 * SQLite text column, a PostgreSQL `jsonb`/`timestamptz` column and a
 * MySQL `json`/`timestamp` column, plus bring-your-own tables whose
 * storage shapes differ (JSON in text, boolean as 0/1, epoch text).
 * Detection reads the structural `columnType`/`dataType` pair every
 * Drizzle column exposes, so contracts still imports no Drizzle.
 *
 * Canonical shapes crossing the port boundary are always: JSON values
 * as parsed values, timestamps as ISO-8601 strings, booleans as
 * booleans. Reads are tolerant of legacy rows (JSON stored as a
 * string in a native JSON column, raw text payloads, `Date` objects,
 * 0/1 booleans) so tables written by older adapters keep reading.
 */
export interface ColumnShapeLike {
  columnType?: string;
  dataType?: string;
}

/** True when the column stores JSON natively (jsonb/json/json-mode). */
export function isNativeJsonColumn(column: ColumnShapeLike): boolean {
  return column?.dataType === "json";
}

/**
 * Canonical JSON value -> column value. Native JSON columns take the
 * value itself (object/array/primitive); text columns take its JSON
 * text, so a string payload round-trips as a string instead of being
 * conflated with a JSON document. `null`/`undefined` become SQL NULL.
 */
export function shapeJsonForColumn(
  column: ColumnShapeLike,
  value: unknown
): unknown {
  if (value === null || value === undefined) return null;
  if (isNativeJsonColumn(column)) return value;
  return JSON.stringify(value) ?? null;
}

/**
 * Column value -> canonical JSON value. Tolerates native values,
 * JSON text, and legacy raw text (returned as the string it is).
 * SQL NULL reads as `undefined` (absent), matching the ports.
 */
export function parseJsonColumn(value: unknown): any {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * Canonical timestamp (ISO string or Date) -> column value. Date-mode
 * columns (MySQL `timestamp`/`datetime`, PostgreSQL timestamp in date
 * mode) take a `Date` — their mappers reject ISO strings; string/text
 * columns take ISO text. Unparseable input passes through unchanged
 * so the database, not the adapter, reports it.
 */
export function shapeTimestampForColumn(
  column: ColumnShapeLike,
  value: unknown
): unknown {
  if (value === null || value === undefined) return null;
  const when = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(when.getTime())) return value;
  if (column?.dataType === "date") return when;
  // MySQL DATETIME string-mode columns store UTC wall time; ISO text
  // with T/Z is not a valid DATETIME literal.
  if (column?.columnType === "MySqlDateTimeString") {
    return when.toISOString().replace("T", " ").replace("Z", "");
  }
  return when.toISOString();
}

/**
 * Column value -> canonical ISO timestamp string. Normalizes `Date`
 * objects and PostgreSQL string-mode output
 * (`2026-12-24 10:00:00+00`) so canonical records compare and sort
 * identically on every dialect. SQL NULL reads as `undefined`.
 */
export function parseTimestampColumn(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  // Naive "YYYY-MM-DD HH:mm:ss(.fff)" is MySQL DATETIME output: UTC
  // wall time by contract, not local time (new Date would read it
  // in the process time zone and shift the instant).
  const naive = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text);
  const when = new Date(naive ? `${text.replace(" ", "T")}Z` : text);
  return Number.isNaN(when.getTime()) ? text : when.toISOString();
}

/**
 * Canonical boolean -> column value. Boolean columns (including
 * SQLite integer-boolean mode and MySQL boolean) take the boolean;
 * a plain integer bring-your-own column takes 1/0.
 */
export function shapeBooleanForColumn(
  column: ColumnShapeLike,
  value: unknown
): unknown {
  if (value === null || value === undefined) return null;
  const bool = Boolean(value);
  return column?.dataType === "boolean" ? bool : bool ? 1 : 0;
}

/** Column value -> canonical boolean; SQL NULL reads as `undefined`. */
export function parseBooleanColumn(value: unknown): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value === "true" || value === "1";
  return Boolean(value);
}

/**
 * Canonical epoch milliseconds -> column value. Epoch columns are
 * `bigint` mode-number on PostgreSQL/MySQL (a 32-bit `integer`/`int`
 * overflows epoch-ms) and plain `integer` on SQLite (64-bit there);
 * those take the number itself. A bring-your-own date-mode timestamp
 * column takes a `Date`, and a text column takes the decimal text, so
 * an existing table with either shape works without a fork.
 */
export function shapeEpochMsForColumn(
  column: ColumnShapeLike,
  value: unknown
): unknown {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) return value;
  if (column?.dataType === "date") return new Date(ms);
  if (column?.dataType === "string" && !isDecimalColumn(column)) {
    return String(ms);
  }
  return ms;
}

/**
 * Column value -> canonical epoch milliseconds. Tolerates numbers,
 * numeric text, `bigint` values and `Date` objects from
 * bring-your-own timestamp columns. SQL NULL reads as `undefined`.
 */
export function parseEpochMsColumn(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.getTime();
  const ms = Number(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** True for exact-decimal columns (pg `numeric`, mysql `decimal`). */
export function isDecimalColumn(column: ColumnShapeLike): boolean {
  return (
    column?.columnType === "PgNumeric" ||
    column?.columnType === "MySqlDecimal"
  );
}

/**
 * Canonical decimal (e.g. an exchange rate) -> column value. Every
 * string-mode column takes the exact normalized decimal text:
 * PostgreSQL `numeric`, MySQL `decimal`, and SQLite/D1 `text`
 * (SQLite has no exact decimal type, so the string itself is the
 * exact storage — never `real`). Only a bring-your-own float/real
 * column takes the number, accepting binary-float storage by the
 * developer's choice. The port boundary is an exact DecimalString
 * either way.
 */
export function shapeDecimalForColumn(
  column: ColumnShapeLike,
  value: unknown
): unknown {
  if (value === null || value === undefined) return null;
  return column?.dataType === "string"
    ? normalizeDecimal(value as DecimalInput)
    : Number(value);
}

/** Column value -> exact DecimalString; SQL NULL reads as `undefined`. */
export function parseDecimalColumn(value: unknown): DecimalString | undefined {
  if (value === null || value === undefined) return undefined;
  try {
    return normalizeDecimal(value as DecimalInput);
  } catch {
    return undefined;
  }
}
