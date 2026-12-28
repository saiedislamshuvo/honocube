import { ApiError } from "../utils/errors.js";

/**
 * Declarative unique / reference enforcement (true-gaps v3).
 *
 * Before this module every app hand-wrote hook queries for SKU/slug/
 * email uniqueness and ghost-FK rejection — tenant-scoped,
 * soft-delete aware, batch aware, each slightly different. The
 * resource now declares `unique` / `references` and the shared write
 * pipeline checks them after the validator and before-hook, so every
 * surface (create, update, batch, import, sync) gets the same guard
 * with the final, normalized values.
 *
 * Semantics:
 * - Unique: live rows only (soft-deleted rows do not block reuse),
 *   tenant-scoped when tenancy is active (unless `tenant: false`),
 *   the row being updated is excluded, null in any field skips the
 *   rule (SQL unique semantics), duplicates inside one atomic batch
 *   are caught via the caller's seen-set (siblings are not in the DB
 *   yet when units prepare). Conflict answers 409 UNIQUE_CONFLICT
 *   naming the field(s), never the other row.
 * - References: a non-null value must name a live row in the target
 *   table, tenant-scoped when the target carries the tenant column
 *   (unless `tenancy: false`). Missing answers 422
 *   REFERENCE_NOT_FOUND naming the field. Updates that do not touch
 *   the field are not re-checked, so a pre-existing dangling value
 *   does not block unrelated patches.
 *
 * Both are check-then-write guards: under concurrency only a
 * database unique/FK constraint is race-proof, so keep those in the
 * schema — `mapConstraintError` turns their violations into the same
 * clean 409/422 instead of a raw 500.
 */

export interface NormalizedUnique {
  fields: string[];
  ignoreCase: boolean;
  tenant: boolean;
}

export function normalizeUnique(config: any): NormalizedUnique[] {
  const rules = config?.unique;
  if (rules === undefined) return [];
  if (!Array.isArray(rules)) {
    throw new Error(
      `Resource '${config.name}': 'unique' must be an array like ["sku", ["tenantId", "code"]].`
    );
  }
  return rules.map((rule: any) => {
    if (typeof rule === "string" && rule) {
      return { fields: [rule], ignoreCase: false, tenant: true };
    }
    if (Array.isArray(rule) && rule.length > 0 && rule.every((f: any) => typeof f === "string" && f)) {
      return { fields: [...rule], ignoreCase: false, tenant: true };
    }
    if (
      rule && typeof rule === "object" && Array.isArray(rule.fields) &&
      rule.fields.length > 0 && rule.fields.every((f: any) => typeof f === "string" && f)
    ) {
      return {
        fields: [...rule.fields],
        ignoreCase: rule.ignoreCase === true,
        tenant: rule.tenant !== false,
      };
    }
    throw new Error(
      `Resource '${config.name}': each 'unique' rule must be a field name, ` +
        `an array of field names, or { fields: [...], ignoreCase?, tenant? }.`
    );
  });
}

export interface NormalizedReference {
  field: string;
  table: any;
  key: string;
  softDelete?: string;
  tenancy: boolean;
}

export function normalizeReferences(config: any): NormalizedReference[] {
  const refs = config?.references;
  if (refs === undefined) return [];
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) {
    throw new Error(
      `Resource '${config.name}': 'references' must be an object like { customerId: customers }.`
    );
  }
  return Object.entries(refs).map(([field, rule]: [string, any]) => {
    // Object form carries a `table` property; a bare Drizzle table
    // object never does.
    if (rule && typeof rule === "object" && "table" in rule) {
      if (!rule.table) {
        throw new Error(`Resource '${config.name}': references.${field}.table is required.`);
      }
      return {
        field,
        table: rule.table,
        key: typeof rule.key === "string" && rule.key ? rule.key : "id",
        softDelete: typeof rule.softDelete === "string" ? rule.softDelete : undefined,
        tenancy: rule.tenancy !== false,
      };
    }
    if (!rule || typeof rule !== "object") {
      throw new Error(
        `Resource '${config.name}': references.${field} must be a table or { table, key?, softDelete?, tenancy? }.`
      );
    }
    return { field, table: rule, key: "id", tenancy: true };
  });
}

/** Fail-fast config validation, called at define time. */
export function validateConstraints(config: any): void {
  normalizeUnique(config);
  normalizeReferences(config);
  if (config?.uniqueFields !== undefined) {
    throw new Error(
      `Resource '${config.name}': 'uniqueFields' was replaced by 'unique' ` +
        `(enforced on every write, not only restore). Rename it: unique: ${JSON.stringify(config.uniqueFields)}.`
    );
  }
}

const normValue = (value: any, ignoreCase: boolean): string =>
  ignoreCase && typeof value === "string" ? value.toLowerCase() : String(value);

/**
 * Checks one prepared unit's final data against the declared rules.
 * `seen` is shared across the units of one atomic call so intra-batch
 * duplicates fail even though no sibling is inserted yet; entries a
 * unit registers are recorded on `unit.constraintKeys` so a partial
 * (import) caller can release them when that unit fails.
 */
export async function checkConstraints(
  config: any,
  ctx: any,
  unit: any,
  tx: any,
  data: any,
  seen: Set<string>
): Promise<void> {
  const uniqueRules = normalizeUnique(config);
  const references = normalizeReferences(config);
  if (uniqueRules.length === 0 && references.length === 0) return;

  const tenancy = unit.tenantOverride !== undefined
    ? { isTenancyActive: true, isBypassed: false, tenantVal: unit.tenantOverride, tenantField: ctx.tenancy.tenantField }
    : ctx.tenancy;
  const tenantField = tenancy?.tenantField ?? "tenantId";
  const tenantValue =
    data?.[tenantField] ?? unit.existing?.[tenantField] ??
    (Array.isArray(tenancy?.tenantVal)
      ? tenancy.tenantVal.length === 1 ? tenancy.tenantVal[0] : undefined
      : tenancy?.tenantVal);
  const ops = tx.getOperators();

  // --- Unique -------------------------------------------------------
  for (const rule of uniqueRules) {
    // Effective values: the patch merged over the existing row, so a
    // composite rule sees fields the patch did not touch.
    const values = rule.fields.map((f) =>
      data?.[f] !== undefined ? data[f] : unit.existing?.[f]
    );
    if (values.some((v) => v === undefined || v === null)) continue;
    // An update that changes none of the rule's fields cannot create
    // a new conflict (and must not fail on a pre-existing duplicate).
    if (
      unit.kind === "update" && unit.existing &&
      rule.fields.every((f) => data?.[f] === undefined ||
        normValue(data[f], rule.ignoreCase) === normValue(unit.existing[f], rule.ignoreCase))
    ) {
      continue;
    }

    const tenantScoped =
      rule.tenant && tenancy?.isTenancyActive && !tenancy?.isBypassed &&
      tenantValue !== undefined && tenantValue !== null &&
      !rule.fields.includes(tenantField);
    const seenKey =
      `${rule.fields.join("+")}|${tenantScoped ? String(tenantValue) : ""}|` +
      values.map((v) => normValue(v, rule.ignoreCase)).join("|");
    if (seen.has(seenKey)) {
      throw new ApiError(
        409, "UNIQUE_CONFLICT",
        `Duplicate value for ${rule.fields.join(", ")} within this batch.`,
        { field: rule.fields[0], fields: rule.fields }
      );
    }

    const cols = tx.getColumns(config.table);
    const conditions: any[] = [];
    let queryable = true;
    rule.fields.forEach((field, i) => {
      const col = cols[field];
      if (!col) { queryable = false; return; }
      if (rule.ignoreCase && typeof values[i] === "string" && typeof tx.getSql === "function") {
        // lower() exists on SQLite/PostgreSQL/MySQL; the in-memory
        // comparison below remains the exact check.
        const sql = tx.getSql();
        conditions.push(sql`lower(${col}) = ${values[i].toLowerCase()}`);
      } else if (!(rule.ignoreCase && typeof values[i] === "string")) {
        conditions.push(ops.eq(col, values[i]));
      }
    });
    if (!queryable) {
      throw new ApiError(
        500, "CONFIG_ERROR",
        `Resource '${config.name}': unique field(s) ${rule.fields.join(", ")} are not columns of its table.`
      );
    }
    if (config.softDelete && cols[config.softDelete]) {
      conditions.push(ops.isNull(cols[config.softDelete]));
    }
    if (tenantScoped && cols[tenantField]) {
      conditions.push(ops.eq(cols[tenantField], tenantValue));
    }
    const rows = await tx.findMany(config.table, {
      where: conditions.length ? (c: any, o: any) => o.and(...conditions) : undefined,
    });
    const conflict = (rows ?? []).some((row: any) => {
      if (unit.existing && String(row.id) === String(unit.existing.id)) return false;
      return rule.fields.every((f, i) =>
        normValue(row[f], rule.ignoreCase) === normValue(values[i], rule.ignoreCase)
      );
    });
    if (conflict) {
      throw new ApiError(
        409, "UNIQUE_CONFLICT",
        `A live record already uses this ${rule.fields.join(", ")}.`,
        { field: rule.fields[0], fields: rule.fields }
      );
    }
    seen.add(seenKey);
    (unit.constraintKeys ??= []).push(seenKey);
  }

  // --- References ---------------------------------------------------
  for (const ref of references) {
    if (!(ref.field in (data ?? {}))) continue; // untouched on update
    const value = data[ref.field];
    if (value === undefined || value === null) continue;
    const targetCols = tx.getColumns(ref.table);
    if (!targetCols[ref.key]) {
      throw new ApiError(
        500, "CONFIG_ERROR",
        `Resource '${config.name}': references.${ref.field} target has no '${ref.key}' column.`
      );
    }
    const conditions: any[] = [ops.eq(targetCols[ref.key], value)];
    if (ref.softDelete && targetCols[ref.softDelete]) {
      conditions.push(ops.isNull(targetCols[ref.softDelete]));
    }
    if (
      ref.tenancy && tenancy?.isTenancyActive && !tenancy?.isBypassed &&
      tenantValue !== undefined && tenantValue !== null && targetCols[tenantField]
    ) {
      conditions.push(ops.eq(targetCols[tenantField], tenantValue));
    }
    const rows = await tx.findMany(ref.table, {
      where: (c: any, o: any) => o.and(...conditions),
      limit: 1,
    });
    if (!rows || rows.length === 0) {
      throw new ApiError(
        422, "REFERENCE_NOT_FOUND",
        `Field '${ref.field}' does not reference an existing record.`,
        { field: ref.field }
      );
    }
  }
}

/**
 * Maps a database unique/FK constraint violation (the race backstop
 * behind the declarative checks) to the same clean error the checks
 * produce. Returns null for anything else. Messages are matched
 * across SQLite/D1/libSQL, PostgreSQL and MySQL; the raw message
 * (which can embed values) is never forwarded.
 */
export function mapConstraintError(err: any): ApiError | null {
  if (!err || err instanceof ApiError) return null;
  const message = String(err?.message ?? err);
  const code = String(err?.code ?? "");
  if (
    /unique constraint|duplicate key value violates unique|duplicate entry .* for key/i.test(message) ||
    code === "23505" || code === "ER_DUP_ENTRY" || code === "SQLITE_CONSTRAINT_UNIQUE"
  ) {
    return new ApiError(
      409, "UNIQUE_CONFLICT",
      "A live record already uses this value (database unique constraint)."
    );
  }
  if (
    /foreign key constraint|violates foreign key constraint|a foreign key constraint fails/i.test(message) ||
    code === "23503" || code === "ER_NO_REFERENCED_ROW_2" || code === "SQLITE_CONSTRAINT_FOREIGNKEY"
  ) {
    return new ApiError(
      422, "REFERENCE_NOT_FOUND",
      "A referenced record does not exist (database foreign-key constraint)."
    );
  }
  return null;
}
