import { ApiError } from "../utils/errors.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { parseBatchDeleteBody } from "../core/validation.js";

/**
 * Deletes multiple records. The bulk SQL scope/tenancy predicates are combined
 * with per-row authorization and workflow checks, so a batch delete cannot
 * bypass the rules a single-row delete enforces.
 */
export async function batchDeleteResources(deps: any, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, checkWorkflowParentLock,
    enforceWorkflowMutation, runTransaction,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
    shouldAuditAction, resolveActorId, dispatchAudit, emitEvent, invalidateCache,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-delete");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const hasParentLockForDelete = !!(
    config.workflow?.parentLock ||
    (globalConfig as any)?._workflowLocks?.some((l: any) => l.childTable === config.table)
  );

  const body = await c.req.json();
  const parsed = parseBatchDeleteBody(body);
  let targetIds = parsed.ids;

  // Enforce per-row authorization and workflow policy on the rows this
  // batch will actually delete (the same scope/tenancy constraints the bulk
  // write applies), so batch deletes cannot bypass single-row rules.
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
    for (const rec of existingRecords) {
      await checkAccess(appContext, "delete", rec);
      if (hasParentLockForDelete) await checkWorkflowParentLock(adapter, rec);
      await enforceWorkflowMutation(rec, appContext);
    }
  }

  const result = await runTransaction(c, async (tx: any) => {
    const stmts: any[] = [];
    if (config.hooks?.beforeBatchDelete) {
      const hookedIds = await config.hooks.beforeBatchDelete(targetIds, c, tx, appContext, stmts);
      if (hookedIds) targetIds = hookedIds;
    }

    if (targetIds.length === 0) return 0;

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

    if (shouldRecordOutboxEvent("batch-delete")) {
      const batchDeleteOutboxEntry = createOutboxEntry(
        "batch-delete",
        targetIds.join(","),
        { ids: targetIds, tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null },
        tenancy.isTenancyActive ? tenancy.tenantVal : null
      );
      await persistOutboxEntry(batchDeleteOutboxEntry, tx, c, appContext);
    }

    if (config.softDelete) {
      conditions.push(ops.isNull(cols[config.softDelete]));
      await tx.getDb().update(config.table).set({ [config.softDelete]: new Date().toISOString() }).where(ops.and(...conditions));
    } else {
      await tx.getDb().delete(config.table).where(ops.and(...conditions));
    }

    if (config.search?.virtualTable?.sync === "hooks") {
      for (const tid of targetIds) {
        await syncVirtualTableRecord("delete", { id: tid }, config.search.virtualTable, (config.search.fields || []) as string[], tx);
      }
    }

    if (config.hooks?.afterBatchDelete) {
      await config.hooks.afterBatchDelete(targetIds, c, tx, appContext);
    }

    return targetIds.length;
  });

  await emitEvent(appContext, "batch-delete", undefined, targetIds, tenancy, c);
  await invalidateCache();

  if (shouldAuditAction("batch-delete")) {
    const actorId = await resolveActorId(c, appContext);
    for (const targetId of targetIds) {
      await dispatchAudit({
        resource: config.name,
        recordId: targetId,
        action: "batch-delete",
        actorId,
        tenantId: tenancy.isTenancyActive ? String(tenancy.tenantVal) : null,
        diff: [],
        ip: getClientIp(c),
        userAgent: getUserAgent(c),
        timestamp: new Date().toISOString(),
      }, c, appContext);
    }
  }

  return c.json({ success: true, deleted: result });
}
