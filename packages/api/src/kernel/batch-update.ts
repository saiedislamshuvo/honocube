import { ApiError } from "../utils/errors.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { computeFieldDiff, sanitizeAuditSnapshot } from "../extensions/audit-helpers.js";
import { parseBatchUpdateBody, resolveValidators, validateWith } from "../core/validation.js";

/**
 * Updates multiple records. Per-row authorization and workflow checks are
 * combined with the bulk scope/tenancy predicates, so a batch update cannot
 * bypass single-row mutation rules. FLAC write policy and the resource update
 * validator apply to the shared payload; the outbox, audit and event seams
 * run exactly as before.
 */
export async function batchUpdateResources(deps: any, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
    runTransaction, shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString, emitEvent, invalidateCache,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-update");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const hasParentLockConfigured = !!(
    config.workflow?.parentLock ||
    (globalConfig as any)?._workflowLocks?.some((l: any) => l.childTable === config.table)
  );

  const body = await c.req.json();
  const parsed = parseBatchUpdateBody(body);
  let targetIds = parsed.ids;
  let updateData = parsed.data;

  // Sanitize write payload (FLAC)
  updateData = await sanitizeWritePayload(updateData, appContext);

  // Enforce per-row authorization and workflow policy on the rows this
  // batch will actually touch (the same scope/tenancy constraints the bulk
  // write applies), so batch mutations cannot bypass single-row rules.
  if (targetIds.length > 0) {
    const cols = adapter.getColumns(config.table as any) as any;
    const ops = adapter.getOperators();
    const rowConditions = [
      ops.inArray(cols.id, targetIds),
      ...buildConstraintConditions(appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition),
    ];
    const existingRecords: any[] = await adapter.findMany(config.table, {
      where: rowConditions.length > 1 ? ops.and(...rowConditions) : rowConditions[0],
    }) as any[];
    const strippedFields = new Set<string>();
    for (const rec of existingRecords) {
      await checkAccess(appContext, "update", rec);
      if (hasParentLockConfigured) await checkWorkflowParentLock(adapter, rec);
      for (const field of await enforceWorkflowMutation(rec, appContext, Object.keys(updateData))) {
        strippedFields.add(field);
      }
    }
    for (const field of strippedFields) delete updateData[field];
  }

  // Prevent tenant-hopping
  if (!tenancy.isBypassed && tenancy.isTenancyActive && tenancy.tenantField in updateData) {
    const attemptedTenant = updateData[tenancy.tenantField];
    if (attemptedTenant !== undefined) {
      if (Array.isArray(tenancy.tenantVal)) {
        if (!tenancy.tenantVal.includes(attemptedTenant)) {
          throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
        }
      } else if (attemptedTenant !== tenancy.tenantVal) {
        throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
      }
    }
    delete updateData[tenancy.tenantField];
  }

  // Validate data payload
  const { update: validator } = resolveValidators(config.validator);
  const validatedData = await validateWith(validator, updateData);

  // Strip tenant field from validatedData if not bypassed
  if (!tenancy.isBypassed && tenancy.isTenancyActive && tenancy.tenantField in validatedData) {
    delete validatedData[tenancy.tenantField];
  }

  // Auto Timestamps
  const ts = getTimestampFields();
  if (ts && ts.updated) {
    validatedData[ts.updated] = new Date().toISOString();
  }

  const record = await runTransaction(c, async (tx: any) => {
    const stmts: any[] = [];
    if (config.hooks?.beforeBatchUpdate) {
      const hooked = await config.hooks.beforeBatchUpdate(targetIds, validatedData, c, tx, appContext, stmts);
      if (hooked) {
        targetIds = hooked.ids;
        updateData = hooked.data;
      }
    }

    if (targetIds.length === 0) return 0;
    if (Object.keys(validatedData).length === 0) return targetIds.length;

    let scopedWhere;
    const cols = tx.getColumns(config.table as any) as any;
    const ops = tx.getOperators();
    if (config.scope) {
      scopedWhere = config.scope(cols, ops, appContext);
    }

    const idCol = cols.id;
    const conditions: any[] = [ops.inArray(idCol, targetIds)];
    if (tenancy.writeTenantCondition || tenancy.tenantCondition) {
      conditions.push(tenancy.writeTenantCondition || tenancy.tenantCondition);
    }
    if (scopedWhere) conditions.push(scopedWhere);
    if (config.softDelete) conditions.push(ops.isNull(cols[config.softDelete]));

    const result: any = await tx.getDb().update(config.table).set(validatedData).where(ops.and(...conditions));
    const updatedCount = result.changes ?? result.rowCount ?? targetIds.length;

    if (shouldRecordOutboxEvent("batch-update")) {
      const batchUpdateOutboxEntry = createOutboxEntry(
        "batch-update",
        targetIds.join(","),
        { ids: targetIds, data: validatedData, tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null },
        tenancy.isTenancyActive ? tenancy.tenantVal : null
      );
      await persistOutboxEntry(batchUpdateOutboxEntry, tx, c, appContext);
    }

    if (config.hooks?.afterBatchUpdate) {
      await config.hooks.afterBatchUpdate(targetIds, c, tx, appContext);
    }

    return updatedCount;
  });

  await emitEvent(appContext, "batch-update", validatedData, targetIds, tenancy, c);
  await invalidateCache();

  if (shouldAuditAction("batch-update")) {
    const actorId = await resolveActorId(c, appContext);
    for (const targetId of targetIds) {
      await dispatchAudit({
        resource: config.name,
        recordId: targetId,
        action: "batch-update",
        actorId,
        tenantId: tenancy.isTenancyActive ? String(tenancy.tenantVal) : null,
        diff: computeFieldDiff(null, validatedData, auditExcludeFields, auditMaskFields, auditMaskString),
        newData: auditConfigObj?.includeSnapshots
          ? sanitizeAuditSnapshot(validatedData, auditExcludeFields, auditMaskFields, auditMaskString)
          : null,
        ip: getClientIp(c),
        userAgent: getUserAgent(c),
        timestamp: new Date().toISOString(),
      }, c, appContext);
    }
  }

  return c.json({ success: true, updated: record });
}
