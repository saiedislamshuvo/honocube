import { ApiError } from "../utils/errors.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import { normalizeUnique } from "./constraints.js";

/**
 * Soft-delete restore endpoint (epic #384 phase 6):
 * `POST /:id/restore`, opt-in via `methods: ["restore"]` and only mounts
 * when `softDelete` is configured (method registry requiresConfig).
 *
 * Own `restore` permission — being able to delete or update does not
 * imply being able to resurrect. The record must currently be trashed
 * and inside the caller's tenant/scope; a live or invisible record
 * answers 404. Unique values reused while the record was trashed (the
 * classic SKU-reuse case) answer 409 UNIQUE_CONFLICT naming the field,
 * checked before the write and again via the database constraint.
 * Children are not cascade-restored. Audit/outbox/realtime emit the
 * `restore` action through the shared write pipeline.
 */
export async function restoreResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, writePipeline,
    finalize, resolveWith,
  } = deps;

  if (!config.softDelete) {
    throw new ApiError(400, "SOFT_DELETE_NOT_CONFIGURED", "This resource has no softDelete configured.");
  }

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccessPreload(checkAccess, appContext, "restore");
  const id = c.req.param("id")!;

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const tenantCondition = tenancy.writeTenantCondition || tenancy.tenantCondition;

  // Load the trashed row inside tenant/scope. buildConstraintConditions
  // cannot be reused here — it carries the live-only soft-delete filter.
  const trashedPredicate = (cols: any, ops: any) => {
    const conditions: any[] = [
      ops.eq(cols.id, id),
      ops.isNotNull(cols[config.softDelete]),
    ];
    if (tenantCondition) conditions.push(tenantCondition);
    if (config.scope) {
      const scoped = config.scope(cols, ops, appContext);
      if (scoped) conditions.push(scoped);
    }
    return ops.and(...conditions);
  };
  const existingRecord = await adapter.findFirst(config.table, { where: trashedPredicate });
  if (!existingRecord) throw ApiError.notFound();
  // Row authorization before the unique-conflict probe, which would
  // otherwise leak live values to unauthorized callers.
  await checkRowAccess(checkAccess, appContext, "restore", existingRecord);

  // Unique-conflict pre-check: a live record may have taken this record's
  // unique value while it was trashed.
  const cols = adapter.getColumns(config.table as any) as Record<string, any>;
  const ops = adapter.getOperators();
  const liveConditions = buildConstraintConditions(appContext, adapter, tenantCondition);
  // Declared `unique` rules (composite / ignoreCase / tenant:false
  // included) with the same semantics as the write pipeline.
  const declaredRules = normalizeUnique(config);
  const declaredSingle = new Set(
    declaredRules.filter((r) => r.fields.length === 1).map((r) => r.fields[0])
  );
  for (const rule of declaredRules) {
    const values = rule.fields.map((f) => existingRecord[f]);
    if (values.some((v: any) => v === undefined || v === null)) continue;
    const conditions: any[] = [ops.isNull(cols[config.softDelete])];
    if (rule.tenant && tenantCondition) conditions.push(tenantCondition);
    rule.fields.forEach((field, i) => {
      if (rule.ignoreCase && typeof values[i] === "string" && typeof adapter.getSql === "function") {
        const sql = adapter.getSql();
        conditions.push(sql`lower(${cols[field]}) = ${values[i].toLowerCase()}`);
      } else if (!(rule.ignoreCase && typeof values[i] === "string")) {
        conditions.push(ops.eq(cols[field], values[i]));
      }
    });
    const conflicts = await adapter.findMany(config.table, {
      where: (cCols: any, cOps: any) => cOps.and(...conditions),
    });
    const norm = (v: any) =>
      rule.ignoreCase && typeof v === "string" ? v.toLowerCase() : String(v);
    if (conflicts.some((r: any) =>
      String(r.id) !== String(id) &&
      rule.fields.every((f, i) => norm(r[f]) === norm(values[i]))
    )) {
      throw new ApiError(
        409,
        "UNIQUE_CONFLICT",
        `Cannot restore: a live record already uses this ${rule.fields.join(", ")}.`,
        { field: rule.fields[0], fields: rule.fields, ...(rule.fields.length === 1 ? { value: values[0] } : {}) }
      );
    }
  }
  for (const [field, col] of Object.entries(cols)) {
    if (field === "id" || field === config.softDelete) continue;
    if (!(col as any)?.isUnique || declaredSingle.has(field)) continue;
    const value = existingRecord[field];
    if (value === undefined || value === null) continue;
    const conflicts = await adapter.findMany(config.table, {
      where: (cCols: any, cOps: any) =>
        cOps.and(cOps.eq(cCols[field], value), ...liveConditions),
    });
    if (conflicts.some((r: any) => String(r.id) !== String(id))) {
      throw new ApiError(
        409,
        "UNIQUE_CONFLICT",
        `Cannot restore: a live record already uses ${field} '${value}'.`,
        { field, value }
      );
    }
  }

  const unit: any = {
    kind: "restore",
    source: "single",
    authorizeAction: "restore",
    id,
    existing: existingRecord,
    data: {},
    predicate: trashedPredicate(cols, ops),
  };

  let written: any[];
  try {
    ({ written } = await writePipeline.executeWrites(
      { c, appContext, adapter, tenancy },
      [unit],
      {}
    ));
  } catch (err: any) {
    // Database-level unique constraint (e.g. conflict outside the
    // caller's scope, invisible to the pre-check) is still a 409.
    const message = String(err?.message ?? err);
    if (/unique|duplicate entry/i.test(message) && !(err instanceof ApiError)) {
      throw new ApiError(409, "UNIQUE_CONFLICT", "Cannot restore: a unique value is already in use by a live record.");
    }
    throw err;
  }
  let record = written[0].record;

  const reloadWith = resolveWith("detail");
  if (reloadWith) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (rCols: any, { eq }: any) => eq(rCols.id, id),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name,
    });
    if (reloaded) record = reloaded;
  }

  const data = await finalize(record, appContext, config, c, "detail", tenancy);
  return c.json({ success: true, data });
}
