/**
 * defineImport — the import descriptor. The resource declares data
 * and rules; this declares the file shape. One descriptor can mix,
 * in a single import: flat fields, nested multi-sheet workbooks
 * (parent sheet first, child sheets linked by business key),
 * dynamic pivot columns for any foreign table, separated values in
 * one cell, and foreign lookups (resolve-only or create-if-allowed).
 *
 * ```ts
 * export const workOrderImport = defineImport({
 *   name: "work-orders",
 *   sheets: [
 *     { sheet: "Work Orders", resource: "workOrders", lookupBy: "number",
 *       columns: { "WO No": "number", Customer: "customerName" },
 *       updateWhen: { status: "draft" }, protect: ["createdBy"] },
 *     { sheet: "Items", resource: "workOrderItems",
 *       lookupBy: ["workOrderNumber", "lineNo"],
 *       columns: { "WO No": "workOrderNumber", Product: "productSku", Qty: "qty",
 *                  Tags: { field: "tags", split: ",", to: "itemTags",
 *                          valueField: "tag", linkField: "workOrderNumber",
 *                          linkFrom: "workOrderNumber" } },
 *       foreign: { productSku: { resource: "products", by: "sku", create: false } },
 *       dynamic: [{ pattern: "price_{currency}", to: "itemPrices",
 *                   keyField: "currencyCode", valueField: "amount",
 *                   linkField: "workOrderNumber", linkFrom: "workOrderNumber",
 *                   keys: ["BDT", "USD"] }] },
 *   ],
 * });
 * // createApp({ plugins: [createImportPlugin({ imports: [workOrderImport] })] })
 * ```
 */

import type {
  ImportColumnConfig,
  ImportDefinition,
  ImportDynamicColumnConfig,
  ImportResourceRef,
  ImportSheetConfig,
} from "@honocube/contracts";

export type {
  ImportColumnConfig,
  ImportDefinition,
  ImportDynamicColumnConfig,
  ImportSheetConfig,
} from "@honocube/contracts";

const RESOURCE_CONFIG = Symbol.for("honocube.resource_config");

/** Resolve a resource reference (name string or resource app) to its name. */
export function resourceRefName(ref: ImportResourceRef): string {
  if (typeof ref === "string") return ref;
  const name = (ref as any)?.[RESOURCE_CONFIG]?.name;
  if (typeof name === "string" && name) return name;
  throw new Error(
    "Import sheet resource must be a resource name string or a defineResource app."
  );
}

export function sheetName(sheet: ImportSheetConfig): string {
  return sheet.sheet ?? resourceRefName(sheet.resource);
}

/** Identity helper with validation — descriptor only, no app, no routes. */
export function defineImport(definition: ImportDefinition): ImportDefinition {
  if (!definition?.name) throw new Error("defineImport: name is required.");
  if (!Array.isArray(definition.sheets) || definition.sheets.length === 0) {
    throw new Error(`defineImport '${definition.name}': at least one sheet is required.`);
  }
  const seen = new Set<string>();
  for (const sheet of definition.sheets) {
    resourceRefName(sheet.resource);
    if (!sheet.lookupBy) {
      throw new Error(
        `defineImport '${definition.name}' sheet '${sheetName(sheet)}': lookupBy is required.`
      );
    }
    const name = sheetName(sheet);
    if (seen.has(name)) {
      throw new Error(`defineImport '${definition.name}': duplicate sheet '${name}'.`);
    }
    seen.add(name);
    for (const dyn of sheet.dynamic ?? []) {
      if (!dyn.pattern.includes("{") || !dyn.pattern.includes("}")) {
        throw new Error(
          `defineImport '${definition.name}' sheet '${name}': dynamic pattern '${dyn.pattern}' needs a {key} placeholder.`
        );
      }
      resourceRefName(dyn.to);
    }
    for (const col of Object.values(sheet.columns ?? {})) {
      if (typeof col === "object" && col.to) resourceRefName(col.to);
    }
  }
  return definition;
}

export interface TransformedSheet {
  /** Rows for the sheet's own resource, fields mapped. */
  rows: Record<string, unknown>[];
  /** Child rows produced by dynamic/split columns, per target resource. */
  children: Array<{
    resource: string;
    lookupBy: string | string[] | string[][];
    rows: Record<string, unknown>[];
    foreign?: Record<string, any>;
  }>;
  /** Foreign values to pre-create, per source field. */
  foreignCreates: Array<{ resource: string; by: string; values: unknown[] }>;
}

const firstLookupField = (sheet: ImportSheetConfig): string => {
  const l = sheet.lookupBy;
  if (typeof l === "string") return l;
  if (Array.isArray(l) && Array.isArray(l[0])) return (l[0] as string[])[0]!;
  return (l as string[])[0]!;
};

const dynamicRegex = (pattern: string): RegExp => {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^" + escaped.replace(/\\\{[^}]+\\\}/, "(.+)") + "$");
};

/**
 * Transform raw file rows (header -> cell) for one sheet into
 * resource rows plus child rows from dynamic pivot columns and
 * separated-value columns. Pure — no I/O; the plugin writes the
 * result through each resource's kernel import service.
 */
export function transformSheetRows(
  sheet: ImportSheetConfig,
  rawRows: Record<string, unknown>[]
): TransformedSheet {
  const columns = sheet.columns ?? {};
  const childMap = new Map<string, TransformedSheet["children"][number]>();
  const foreignCreateMap = new Map<string, { resource: string; by: string; values: Set<unknown> }>();

  const addChild = (
    resource: string,
    lookupBy: string | string[] | string[][],
    row: Record<string, unknown>,
    foreign?: Record<string, any>
  ) => {
    const key = resource + JSON.stringify(lookupBy);
    let entry = childMap.get(key);
    if (!entry) {
      entry = { resource, lookupBy, rows: [], foreign };
      childMap.set(key, entry);
    }
    entry.rows.push(row);
  };

  const noteForeignCreate = (cfg: any, value: unknown) => {
    if (!cfg?.create || !cfg.resource || value === undefined || value === null || value === "") return;
    const resource = resourceRefName(cfg.resource);
    const by = cfg.by ?? "name";
    const key = resource + ":" + by;
    let entry = foreignCreateMap.get(key);
    if (!entry) {
      entry = { resource, by, values: new Set() };
      foreignCreateMap.set(key, entry);
    }
    entry.values.add(value);
  };

  const rows = rawRows.map((raw) => {
    const out: Record<string, unknown> = {};
    const dynamicCells: Array<{ dyn: ImportDynamicColumnConfig; key: string; value: unknown }> = [];
    const splitCells: Array<{ col: ImportColumnConfig; values: string[] }> = [];

    for (const [header, value] of Object.entries(raw)) {
      if (value === undefined || value === "") continue;
      let matchedDynamic = false;
      for (const dyn of sheet.dynamic ?? []) {
        const m = dynamicRegex(dyn.pattern).exec(header);
        if (m) {
          dynamicCells.push({ dyn, key: m[1]!, value });
          matchedDynamic = true;
          break;
        }
      }
      if (matchedDynamic) continue;
      const col = columns[header];
      if (col === undefined) {
        // Unmapped header: pass through under its own name so plain
        // field-named files keep working without a columns config.
        out[header] = value;
        continue;
      }
      const cfg: ImportColumnConfig = typeof col === "string" ? { field: col } : col;
      if (cfg.split) {
        const values = String(value).split(cfg.split).map((v) => v.trim()).filter(Boolean);
        if (cfg.to) splitCells.push({ col: cfg, values });
        else out[cfg.field] = values;
        continue;
      }
      out[cfg.field] = value;
    }

    const parentKey = firstLookupField(sheet);
    for (const { dyn, key, value } of dynamicCells) {
      const linkFrom = dyn.linkFrom ?? parentKey;
      const linkField = dyn.linkField ?? linkFrom;
      const child: Record<string, unknown> = {
        [linkField]: out[linkFrom],
        [dyn.keyField]: key,
        [dyn.valueField]: value,
      };
      noteForeignCreate(dyn.foreign, key);
      addChild(
        resourceRefName(dyn.to),
        dyn.lookupBy ?? [linkField, dyn.keyField],
        child,
        dyn.foreign?.table
          ? { [dyn.keyField]: dyn.foreign }
          : undefined
      );
    }
    for (const { col, values } of splitCells) {
      const linkFrom = col.linkFrom ?? parentKey;
      const linkField = col.linkField ?? linkFrom;
      const valueField = col.valueField ?? col.field;
      for (const v of values) {
        noteForeignCreate(col.foreign, v);
        addChild(
          resourceRefName(col.to!),
          col.lookupBy ?? [linkField, valueField],
          { [linkField]: out[linkFrom], [valueField]: v },
          col.foreign?.table ? { [valueField]: col.foreign } : undefined
        );
      }
    }
    for (const [field, cfg] of Object.entries(sheet.foreign ?? {})) {
      noteForeignCreate(cfg, out[field]);
    }
    return out;
  });

  return {
    rows,
    children: [...childMap.values()],
    foreignCreates: [...foreignCreateMap.values()].map((e) => ({
      resource: e.resource,
      by: e.by,
      values: [...e.values],
    })),
  };
}

export interface ImportTemplateSheet {
  sheet: string;
  resource: string;
  headers: string[];
  required: string[];
  sample: Record<string, unknown>[];
}

/**
 * Template shape for one import: developer column config wins
 * (aliases, order, sample, required); otherwise headers are
 * generated from the resource fields. Dynamic patterns expand with
 * their declared keys.
 */
export function importTemplate(
  definition: ImportDefinition,
  resourceFields: Record<string, string[]> = {}
): ImportTemplateSheet[] {
  return definition.sheets.map((sheet) => {
    const resource = resourceRefName(sheet.resource);
    const headers: string[] = [];
    const required: string[] = [];
    const sampleRow: Record<string, unknown> = {};
    if (sheet.columns && Object.keys(sheet.columns).length > 0) {
      for (const [header, col] of Object.entries(sheet.columns)) {
        headers.push(header);
        const cfg = typeof col === "string" ? { field: col } : col;
        if (cfg.required) required.push(header);
        if (cfg.sample !== undefined) sampleRow[header] = cfg.sample;
      }
    } else {
      const exclude = new Set(sheet.exclude ?? []);
      for (const field of resourceFields[resource] ?? []) {
        if (exclude.has(field) || field === "id") continue;
        headers.push(field);
      }
      const lookup = firstLookupField(sheet);
      if (!headers.includes(lookup)) headers.unshift(lookup);
      required.push(lookup);
    }
    for (const dyn of sheet.dynamic ?? []) {
      for (const key of dyn.keys ?? []) {
        headers.push(dyn.pattern.replace(/\{[^}]+\}/, key));
      }
    }
    const sample = definition.sample?.[sheetName(sheet)] ??
      (Object.keys(sampleRow).length > 0 ? [sampleRow] : []);
    return { sheet: sheetName(sheet), resource, headers, required, sample };
  });
}

/** Error rows as a downloadable CSV (sheet,row,code,message). */
export function importErrorsCsv(errors: Array<any>): string {
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ["sheet,row,field,code,message"];
  for (const e of errors) {
    lines.push([e.sheet ?? "", (e.index ?? 0) + 1, e.field ?? "", e.code ?? "", e.message ?? ""].map(esc).join(","));
  }
  return lines.join("\n") + "\n";
}
