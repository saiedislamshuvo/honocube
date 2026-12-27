/**
 * Import definitions — the file-shape contract, deliberately separate
 * from the resource contract. A resource declares data and rules; a
 * `defineImport` descriptor (from `@honocube/import`) declares how a
 * user file maps onto one or more resources: flat single sheet,
 * nested multi-sheet workbook, dynamic pivot columns, separated
 * values, and foreign lookups — all in one import, all written
 * through the same kernel write pipeline as batch.
 *
 * This module is types only (zero runtime dependencies). A sheet's
 * `resource` is the resource name (as declared in
 * `defineResource({ name })`) or the resource app object itself.
 */

export type ImportMode = "upsert" | "create-only" | "update-only";

/** Resource reference: name/path string, or the resource app object. */
export type ImportResourceRef = string | object;

export interface ImportForeignKeyConfig<TTable = any> {
  /** Target table for name/id resolution (engine FK resolution). */
  table?: TTable;
  lookupField?: string;
  referenceKey?: string;
  targetField?: string;
  /** Declare the FK target global (no tenant column). */
  tenancy?: false;
  /** Target resource (name or app) when resolving/creating via import. */
  resource?: ImportResourceRef;
  /** Field on the target resource matched by the cell value. */
  by?: string;
  /** Create the foreign record when missing (default false: resolve only). */
  create?: boolean;
}

/** One template column: header alias -> resource field. */
export interface ImportColumnConfig {
  /** Resource field the column writes. */
  field: string;
  /** Template header. Defaults to the field name. */
  header?: string;
  required?: boolean;
  /** Sample cell shown in the generated template. */
  sample?: string | number | boolean;
  /**
   * Separated values in one cell, e.g. `split: ","` turns
   * "red,blue" into two values. With `to`, each value becomes a
   * child row on that resource; without, the field receives an array.
   */
  split?: string;
  /** Child resource receiving one row per separated value. */
  to?: ImportResourceRef;
  /** Child field receiving each separated value (default: `field`). */
  valueField?: string;
  /** Child field linking back to the parent row (default: parent lookup field). */
  linkField?: string;
  /** Parent field whose value links child rows (default: first lookup field). */
  linkFrom?: string;
  /** Child lookup fields for upsert matching. */
  lookupBy?: string | string[] | string[][];
  /** Resolve each separated value against this foreign resource. */
  foreign?: ImportForeignKeyConfig;
}

/**
 * Dynamic pivot columns for any foreign table: pattern
 * `salePrice_{currency}` matches headers `salePrice_BDT`,
 * `salePrice_USD`, … and each non-empty cell becomes a child row
 * `{ [linkField]: <parent key>, [keyField]: "BDT", [valueField]: cell }`
 * on the `to` resource.
 */
export interface ImportDynamicColumnConfig {
  /** Header pattern with one `{key}` placeholder. */
  pattern: string;
  /** Child resource receiving one row per matched column. */
  to: ImportResourceRef;
  /** Child field receiving the captured key (e.g. "currencyCode"). */
  keyField: string;
  /** Child field receiving the cell value (e.g. "amount"). */
  valueField: string;
  /** Child field linking back to the parent row. */
  linkField?: string;
  /** Parent field whose value links child rows. */
  linkFrom?: string;
  /** Child lookup fields for upsert matching. */
  lookupBy?: string | string[] | string[][];
  /** Known keys used to generate template columns (e.g. enabled currencies). */
  keys?: string[];
  /** Resolve the captured key against this foreign resource/table. */
  foreign?: ImportForeignKeyConfig;
}

export interface ImportSheetConfig<TTable = any> {
  /** Sheet name in the workbook/template. Defaults to the resource name. */
  sheet?: string;
  /** Target resource: name string or resource app object. */
  resource: ImportResourceRef;
  /** How a row matches an existing record. */
  lookupBy: string | string[] | string[][];
  modes?: ImportMode[];
  maxRowsPerRequest?: number;
  /**
   * Column mapping / template shape. Keys are template headers,
   * values are field names or column configs. When omitted, the
   * template is generated from the resource fields.
   */
  columns?: Record<string, string | ImportColumnConfig>;
  /** Fields excluded from the generated template. */
  exclude?: string[];
  /** Dynamic pivot columns (any foreign table). */
  dynamic?: ImportDynamicColumnConfig[];
  /** Foreign lookups by source field: resolve-only or create-if-allowed. */
  foreign?: Record<string, ImportForeignKeyConfig<TTable>>;
  /** Table-based FK resolution mappings (engine level). */
  foreignKeys?: Record<string, ImportForeignKeyConfig<TTable>>;
  /** Only update existing records matching these field values; others are skipped. */
  updateWhen?: Record<string, unknown>;
  /** Fields never overwritten on update (still settable on create). */
  protect?: string[];
  /** Skip rows whose values are unchanged (default true). */
  skipUnchanged?: boolean;
}

export interface ImportDefinition {
  /** Import name, used in `/imports/:name/...` routes. */
  name: string;
  /** One sheet = flat import; many sheets = nested workbook, parent first. */
  sheets: ImportSheetConfig[];
  /** Sample rows per sheet name for the generated template. */
  sample?: Record<string, Record<string, unknown>[]>;
}

export interface ImportRowError {
  index: number;
  sheet?: string;
  field?: string;
  code: string;
  message: string;
  error?: any;
}

export interface ImportReport {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  creates: any[];
  updates: any[];
  unchangedRows: any[];
  skippedRows: any[];
  errors: ImportRowError[];
}

/** Per-sheet report returned by the workbook import routes. */
export interface ImportWorkbookReport {
  name: string;
  dryRun: boolean;
  sheets: Record<string, ImportReport>;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  errors: ImportRowError[];
}
