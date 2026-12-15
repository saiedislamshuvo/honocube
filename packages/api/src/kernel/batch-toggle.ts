import { ApiError } from "../utils/errors.js";

/**
 * Toggles a truthiness value on a field across multiple records. Applies the
 * same update authorization, workflow lock and field-write policy as the
 * single-record toggle and update paths, with strict write tenancy.
 */
export async function batchToggleResources(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
    runTransaction, invalidateCache,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-toggle");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const body = await c.req.json();
  const ids: Array<string | number> = Array.isArray(body?.ids) ? body.ids : [];
  const field = typeof body?.field === "string" ? body.field : "";
  const explicitValue: boolean | undefined = typeof body?.value === "boolean" ? body.value : undefined;

  if (ids.length === 0) {
    throw new ApiError(400, "MISSING_IDS", "Batch toggle requires an array of record 'ids'.");
  }
  if (!field) {
    throw new ApiError(400, "MISSING_FIELD", "Batch toggle requires a target 'field' name.");
  }

  const updatedRecords: any[] = [];
  await runTransaction(c, async (tx: any) => {
    for (const targetId of ids) {
      const recordPredicate = buildRecordPredicate(
        targetId, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
      );
      const existing = await adapter.findFirst(config.table, { where: recordPredicate });
      if (!existing) continue;

      await checkAccess(appContext, "update", existing);
      await checkWorkflowParentLock(adapter, existing);
      const workflowStrip = await enforceWorkflowMutation(existing, appContext, [field]);
      if (workflowStrip.has(field)) {
        throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${field}' cannot be toggled while document is locked.`);
      }

      const nextVal = explicitValue !== undefined ? explicitValue : !existing[field];
      const sanitized = await sanitizeWritePayload({ [field]: nextVal }, appContext, existing);
      if (!(field in sanitized)) {
        throw new ApiError(403, "FIELD_FORBIDDEN", `Not authorized to toggle field '${field}' on '${config.name}'.`);
      }

      const ts = getTimestampFields();
      const payload: Record<string, any> = { ...sanitized };
      if (ts && ts.updated) {
        payload[ts.updated] = new Date().toISOString();
      }

      let query: any = tx.updateStmt(config.table, targetId, payload);
      if (recordPredicate) {
        query = query.where(recordPredicate);
      }
      const results = await query;
      const updated = Array.isArray(results) ? results[0] : results;
      updatedRecords.push(updated);
    }
  });

  await invalidateCache();

  return c.json({
    success: true,
    count: updatedRecords.length,
    field,
    data: updatedRecords,
  });
}
