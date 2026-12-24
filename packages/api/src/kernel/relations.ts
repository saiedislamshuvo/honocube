import { ApiError } from "../utils/errors.js";
import { validateWith } from "../core/validation.js";
import type { DatabaseAdapter } from "../adapters/base.js";
import type { ResolvedTenancyContext } from "../tenancy/index.js";

/**
 * Verifies that every pivot target row belongs to the caller's tenant before
 * it is linked. A tenant-free/global pivot target is not forced to have a
 * tenant column.
 */
export const assertPivotTenancy = async (
  tx: DatabaseAdapter<any, any, any>,
  relConfig: any,
  incomingChildren: any[],
  tenancy: ResolvedTenancyContext,
): Promise<void> => {
  if (
    !relConfig.targetTable ||
    (tenancy.isTenancyActive === false || tenancy.isBypassed) ||
    tenancy.tenantVal === undefined || tenancy.tenantVal === null
  ) return;

  const columns = tx.getColumns(relConfig.targetTable) as any;
  const tenantColumn = columns[tenancy.tenantField];
  const referenceColumn = columns[relConfig.targetReferenceKey];
  // Target-only tenant boundary: a tenant-free/global pivot target is not
  // forced to have a tenant column or a nested scope function.
  if (!tenantColumn || !referenceColumn) return;

  const ops = tx.getOperators();
  for (const child of incomingChildren) {
    const reference = child?.[relConfig.referenceKey];
    if (reference === undefined || reference === null) continue;
    const tenantCondition = Array.isArray(tenancy.tenantVal)
      ? ops.inArray(tenantColumn, tenancy.tenantVal)
      : ops.eq(tenantColumn, tenancy.tenantVal);
    const target = await tx.findFirst(relConfig.targetTable, {
      where: ops.and(ops.eq(referenceColumn, reference), tenantCondition),
    });
    if (!target) {
      throw ApiError.notFound("Related resource not found");
    }
  }
};

/**
 * Validates a nested relation child against the relation's declared schema
 * and stamps the caller's tenant onto the child row. Without this, nested
 * children bypass validation and can be created in another tenant.
 */
export const prepareRelationChild = async (
  relConfig: any,
  child: any,
  appContext: any,
  tenancy?: ResolvedTenancyContext,
  tx?: any
): Promise<any> => {
  let out = { ...child };
  // Hidden relation fields are system-only on write too (projection
  // discipline): a nested child payload cannot mass-assign a field
  // the relation never exposes, schema or no schema.
  const stripHidden = (row: any) => {
    for (const field of (relConfig.hidden as string[] | undefined) ?? []) {
      delete row[field];
    }
    return row;
  };
  stripHidden(out);
  if (relConfig.schema) {
    out = stripHidden(await validateWith(relConfig.schema, out));
  }
  if (tenancy?.isTenancyActive && !tenancy.isBypassed && tx) {
    const cols = tx.getColumns(relConfig.table) as any;
    const tenantField = tenancy.tenantField;
    if (cols[tenantField]) {
      const tenantVal = tenancy.tenantVal;
      const allowed = Array.isArray(tenantVal) ? tenantVal : tenantVal != null && tenantVal !== "" ? [tenantVal] : [];
      if (out[tenantField] !== undefined && out[tenantField] !== null) {
        // A child may not hop to a tenant the caller does not hold.
        if (!allowed.map(String).includes(String(out[tenantField]))) {
          throw new ApiError(403, "TENANT_ACCESS_DENIED", "You do not have access to the specified tenant.");
        }
      } else if (allowed.length === 1) {
        out[tenantField] = allowed[0];
      } else if (allowed.length > 1) {
        throw new ApiError(400, "TENANT_REQUIRED", "Tenant identifier is ambiguous; please specify tenant in payload.");
      }
    }
  }
  return out;
};

/**
 * Builds the write statements that synchronize a relation's children with a
 * parent row, honoring the relation strategy (replace/append/upsert). Each
 * child is validated and tenant-stamped before it is written.
 */
export const syncRelations = async (
  tx: any,
  relConfig: any,
  parentId: any,
  incomingChildren: any[],
  isPivot: boolean,
  tenancy?: ResolvedTenancyContext,
  appContext?: any,
  options?: { forceStrategy?: "replace" | "append" | "upsert" }
) => {
  const stmts: any[] = [];
  const relStrategy = options?.forceStrategy ?? relConfig.strategy ?? "replace";
  const ops = tx.getOperators();
  if (isPivot && tenancy) await assertPivotTenancy(tx, relConfig, incomingChildren, tenancy);

  // Validate and tenant-stamp nested children before any of them are written.
  const preparedChildren: any[] = [];
  for (const child of incomingChildren) {
    preparedChildren.push(await prepareRelationChild(relConfig, child, appContext, tenancy, tx));
  }

  if (relStrategy === "replace") {
    stmts.push(tx.getDb().delete(relConfig.table).where(ops.eq(tx.getColumn(relConfig.table, relConfig.foreignKey), parentId)));
    for (const child of preparedChildren) {
      stmts.push(tx.insertStmt(relConfig.table, { ...child, [relConfig.foreignKey]: parentId }));
    }
  } else if (relStrategy === "append") {
    for (const child of preparedChildren) {
      stmts.push(tx.insertStmt(relConfig.table, { ...child, [relConfig.foreignKey]: parentId }));
    }
  } else if (relStrategy === "upsert") {
    let lookupBy = relConfig.lookupBy;
    if (!lookupBy && isPivot) lookupBy = relConfig.referenceKey;
    if (!lookupBy) lookupBy = "id";

    const existingChildren = await tx.getDb().select().from(relConfig.table).where(ops.eq(tx.getColumn(relConfig.table, relConfig.foreignKey), parentId));

    const findExisting = (row: any) => {
      return existingChildren.find((er: any) => {
        if (typeof lookupBy === 'string') return er[lookupBy] === row[lookupBy];
        if (Array.isArray(lookupBy) && typeof lookupBy[0] === 'string') return (lookupBy as string[]).every(k => er[k] === row[k]);
        if (Array.isArray(lookupBy) && Array.isArray(lookupBy[0])) return (lookupBy as string[][]).some(keys => keys.every(k => er[k] === row[k]));
        return false;
      });
    };

    const cCols = tx.getColumns(relConfig.table) as any;

    for (const child of preparedChildren) {
      const existing = findExisting(child);
      if (existing) {
        let updateStmt: any;
        if (cCols.id) {
           // Adapter composes id + foreign-key predicates; never replace
           // the id predicate with .where(...) (H4).
           updateStmt = tx.updateStmt(relConfig.table, existing.id, child,
             ops.eq(cCols[relConfig.foreignKey], parentId));
        } else {
           updateStmt = tx.getDb().update(relConfig.table).set(child);
           if (typeof lookupBy === 'string') updateStmt = updateStmt.where(ops.and(ops.eq(cCols[relConfig.foreignKey], parentId), ops.eq(cCols[lookupBy], existing[lookupBy])));
           else if (Array.isArray(lookupBy) && typeof lookupBy[0] === 'string') {
              updateStmt = updateStmt.where(ops.and(ops.eq(cCols[relConfig.foreignKey], parentId), ...((lookupBy as string[]).map(k => ops.eq(cCols[k], existing[k])))));
           }
        }
        stmts.push(updateStmt);
      } else {
        stmts.push(tx.insertStmt(relConfig.table, { ...child, [relConfig.foreignKey]: parentId }));
      }
    }
  }
  return stmts;
};
