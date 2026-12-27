/**
 * Write-guard table shape (table-ports Phase 1): column mapping for
 * the CAS batch guard table, so an existing renamed guard table works
 * via `atomicity: { writeGuard: { table: myGuardTable, columns: {...} } }`
 * instead of only the canonical `write_guards (id, ok)`.
 *
 * Constraint naming: factories derive the CHECK constraint name from
 * the table name (`<table>_ok`), so two guard tables in one database
 * cannot collide on a hardcoded constraint name. The default table
 * keeps the historical `write_guards_ok` name.
 */
import type {
  ColumnMapping,
  TableDialect,
} from "@honocube/contracts";
import {
  resolveTableShape,
  type TableShapeOptions,
} from "./table-executor.js";

export type WriteGuardField = "id" | "ok";

export const WRITE_GUARD_FIELDS: readonly WriteGuardField[] = ["id", "ok"];

const CANONICAL_SQL_NAMES: Record<WriteGuardField, string> = {
  id: "id",
  ok: "ok",
};

/** Resolved SQL names the batch guard statement is built from. */
export interface WriteGuardShape {
  tableName: string;
  idColumn: string;
  okColumn: string;
}

export interface WriteGuardOptions {
  /**
   * Your guard table object (typed path; enables `columns` mapping),
   * or a plain table name assuming canonical `(id, ok)` columns.
   * Default `write_guards`.
   */
  table?: string | Record<string, any>;
  /** Canonical field -> JS property name on `table`, for renamed columns. */
  columns?: ColumnMapping<WriteGuardField>;
  /** Optional prefix for the default/string table name. Default: none. */
  tablePrefix?: string;
}

export function resolveWriteGuardShape(
  dialect: TableDialect,
  options: WriteGuardOptions = {}
): WriteGuardShape {
  const shape = resolveTableShape(
    dialect,
    "write guard",
    WRITE_GUARD_FIELDS,
    CANONICAL_SQL_NAMES,
    "write_guards",
    options as TableShapeOptions<WriteGuardField>
  );
  return {
    tableName: shape.tableName,
    idColumn: shape.sqlName("id"),
    okColumn: shape.sqlName("ok"),
  };
}

/** CHECK constraint name for a guard table: derived, never hardcoded. */
export function writeGuardConstraintName(tableName: string): string {
  return `${tableName}_ok`;
}
