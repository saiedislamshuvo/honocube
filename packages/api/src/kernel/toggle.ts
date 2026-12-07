import { ApiError } from "../utils/errors.js";

/**
 * Toggles a truthiness value on a single record. Enforces the same update
 * access, workflow lock and field-write policy as the update and batch-toggle
 * paths, with strict write tenancy and response projection.
 */
export async function toggleResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
    runTransaction, invalidateCache, finalize,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  const id = c.req.param("id")!;
  const field = c.req.param("field");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );

  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();

  await checkAccess(appContext, "update", existingRecord);
  await checkWorkflowParentLock(adapter, existingRecord);
  const workflowStrip = await enforceWorkflowMutation(existingRecord, appContext, [field]);
  if (workflowStrip.has(field)) {
    throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${field}' cannot be toggled while document is locked.`);
  }

  if (!(field in existingRecord)) {
    throw new ApiError(400, "INVALID_FIELD", `Field '${field}' does not exist on resource '${config.name}'.`);
  }

  let targetValue: boolean;
  try {
    const body = await c.req.json();
    if (body && typeof body.value === "boolean") {
      targetValue = body.value;
    } else {
      targetValue = !existingRecord[field];
    }
  } catch {
    targetValue = !existingRecord[field];
  }

  const sanitized = await sanitizeWritePayload({ [field]: targetValue }, appContext, existingRecord);
  if (!(field in sanitized)) {
    throw new ApiError(403, "FIELD_FORBIDDEN", `Not authorized to toggle field '${field}' on '${config.name}'.`);
  }

  const updated = await runTransaction(c, async (tx: any) => {
    const ts = getTimestampFields();
    const payload: Record<string, any> = { ...sanitized };
    if (ts && ts.updated) {
      payload[ts.updated] = new Date().toISOString();
    }
    let query: any = tx.updateStmt(config.table, id, payload);
    if (recordPredicate) {
      query = query.where(recordPredicate);
    }
    const results = await query;
    return Array.isArray(results) ? results[0] : results;
  });

  await invalidateCache();

  return c.json({
    success: true,
    field,
    value: targetValue,
    data: await finalize(updated, appContext, config, c, "detail", tenancy),
  });
}
