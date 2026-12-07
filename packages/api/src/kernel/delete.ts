import { ApiError } from "../utils/errors.js";
import {
  parseIfMatchToken,
  versionsMatch,
  preconditionFailedError,
} from "../utils/occ.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { sanitizeAuditSnapshot } from "../extensions/audit-helpers.js";

/**
 * Deletes a single record. Row scope and write tenancy are applied in the
 * lookup and the write predicate; workflow state, per-row authorization,
 * outbox, audit and event emissions follow the same path they did in the
 * resource closure.
 */
export async function deleteResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, runTransaction,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString,
    versionControl, checkWorkflowParentLock,
    emitEvent, invalidateCache,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  const id = c.req.param("id")!;
  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  // Scope and soft-delete filters are part of the lookup, so a row outside
  // the caller's scope is reported as not found instead of exists-leaked.
  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );

  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();

  // Optimistic Concurrency Control (OCC) If-Match Header Verification
  if (versionControl) {
    const currentVersion = existingRecord[versionControl.field];
    const ifMatchRaw = c.req.header("If-Match") || c.req.header("if-match");
    if (ifMatchRaw) {
      const parsedIfMatch = parseIfMatchToken(ifMatchRaw, currentVersion);
      if (!versionsMatch(currentVersion, parsedIfMatch)) {
        throw preconditionFailedError(currentVersion, parsedIfMatch, existingRecord);
      }
    }
  }

  await checkAccess(appContext, "delete", existingRecord);
  await checkWorkflowParentLock(adapter, existingRecord);

  // Document Workflow: Lock against delete in non-editable states
  if (config.workflow) {
    const statusField = config.workflow.field ?? "status";
    const initialStatus = config.workflow.initial ?? "draft";
    const currentState = existingRecord[statusField] ?? initialStatus;
    const stateConfig = config.workflow.states?.[currentState];
    const defaultEditableStates = config.workflow.editableStates ?? [initialStatus];
    const isEditable = stateConfig ? (stateConfig.editable === true) : defaultEditableStates.includes(currentState);

    if (!isEditable) {
      throw new ApiError(403, "WORKFLOW_LOCKED", `Document in state '${currentState}' is locked and cannot be deleted.`);
    }
  }

  await runTransaction(c, async (tx: any) => {
    const stmts: any[] = [];
    if (config.hooks?.beforeDelete) {
      await config.hooks.beforeDelete(id, c, tx, appContext, stmts);
    }

    if (shouldRecordOutboxEvent("delete")) {
      const deletedOutboxEntry = createOutboxEntry(
        "delete",
        id,
        {
          id,
          previous: existingRecord,
          tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null,
        },
        tenancy.isTenancyActive ? tenancy.tenantVal : null
      );
      await persistOutboxEntry(deletedOutboxEntry, tx, c, appContext);
    }

    if (config.softDelete) {
      await tx.update(config.table, id, { [config.softDelete]: new Date().toISOString() }, recordPredicate);
    } else {
      await tx.delete(config.table, id, true, recordPredicate);
    }

    if (config.search?.virtualTable?.sync === "hooks") {
      await syncVirtualTableRecord("delete", { id }, config.search.virtualTable, (config.search.fields || []) as string[], tx);
    }

    if (config.hooks?.afterDelete) {
      await config.hooks.afterDelete(id, c, tx, appContext);
    }
  });

  await emitEvent(appContext, "delete", undefined, [id], tenancy, c);
  await invalidateCache();

  if (shouldAuditAction("delete")) {
    const actorId = await resolveActorId(c, appContext);
    let customMeta: Record<string, unknown> | undefined;
    if (auditConfigObj?.metadata) {
      customMeta = await auditConfigObj.metadata(c, appContext, existingRecord as any);
    }
    await dispatchAudit({
      resource: config.name,
      recordId: id,
      action: "delete",
      actorId,
      tenantId: tenancy.isTenancyActive ? String(tenancy.tenantVal) : null,
      diff: [],
      oldData: auditConfigObj?.includeSnapshots
        ? sanitizeAuditSnapshot(existingRecord, auditExcludeFields, auditMaskFields, auditMaskString)
        : null,
      newData: null,
      metadata: customMeta,
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      timestamp: new Date().toISOString(),
    }, c, appContext);
  }

  return c.json({ success: true });
}
