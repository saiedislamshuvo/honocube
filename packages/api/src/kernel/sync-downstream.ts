import { ApiError } from "../utils/errors.js";
import { evaluateFieldRule } from "../policy/access/field.js";

/**
 * Synchronizes master data from a parent tenant to its subsidiary tenants.
 * Validates target subsidiaries, applies the configured match/overwrite
 * strategy, and reports real created/updated/skipped counts through the
 * resolved transaction and event seams.
 */
export async function syncDownstreamResource(deps: any, c: any) {
  const { config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, runTransaction, emitEvent } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "update");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  if (!tenancy.isTenancyActive || !tenancy.tenantVal || Array.isArray(tenancy.tenantVal)) {
    throw new ApiError(400, "INVALID_TENANT", "A single active source tenant is required to synchronize downstream.");
  }

  const body = await c.req.json().catch(() => ({}));
  const {
    recordIds,
    targetTenantIds,
    strategy = "overwrite",
    matchField = "code",
  } = body as {
    recordIds?: (string | number)[];
    targetTenantIds: (string | number)[];
    strategy?: "overwrite" | "skip" | "clone";
    matchField?: string;
  };

  if (!targetTenantIds || !Array.isArray(targetTenantIds) || targetTenantIds.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "Field 'targetTenantIds' array is required.");
  }

  if (!globalConfig?.tenancy?.hierarchy?.getSubsidiaryIds) {
    // Without the authoritative subsidiary membership port, accepting arbitrary
    // targetTenantIds would let any updater clone sensitive records into other
    // organizations. Self-targeting is also a no-op: refuse rather than pretend.
    throw new ApiError(403, "DOWNSTREAM_SYNC_UNAUTHORIZED", "Downstream synchronization requires an authoritative subsidiary resolver.");
  }

  // If hierarchy subsidiary resolver is configured, validate target tenants
  if (globalConfig?.tenancy?.hierarchy?.getSubsidiaryIds) {
    const allowedSubs = await globalConfig.tenancy.hierarchy.getSubsidiaryIds(tenancy.tenantVal, c, appContext);
    const allowedSubStrings = new Set(allowedSubs.map(String));
    for (const tid of targetTenantIds) {
      if (!allowedSubStrings.has(String(tid))) {
        throw new ApiError(403, "FORBIDDEN", `Target tenant '${tid}' is not a subsidiary of company '${tenancy.tenantVal}'.`);
      }
    }
  }

  // 1. Fetch source records belonging strictly to current parent tenant
  const cols = adapter.getColumns(config.table as any) as any;
  const ops = adapter.getOperators();
  const tenantCol = cols[tenancy.tenantField];

  const sourceConditions: any[] = [ops.eq(tenantCol, tenancy.tenantVal)];
  if (config.softDelete && cols[config.softDelete]) {
    sourceConditions.push(ops.isNull(cols[config.softDelete]));
  }
  if (config.scope) {
    const scoped = config.scope(cols, ops, appContext);
    if (scoped) sourceConditions.push(scoped);
  }
  if (recordIds && recordIds.length > 0) {
    sourceConditions.push(ops.inArray(cols.id, recordIds));
  }

  const sourceRecords: any[] = await adapter.findMany(config.table, {
    where: () => ops.and(...sourceConditions),
  });

  // Each source row must independently be updatable before copying. Without
  // this, a generic update permission becomes an unintended sync policy.
  for (const record of sourceRecords) {
    await checkAccess(appContext, "update", record);
    if (config.fields) {
      for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
        if ((rule as any).read !== undefined) {
          const allowed = await evaluateFieldRule((rule as any).read, globalConfig, appContext, record);
          if (!allowed) delete (record as any)[fieldName];
        }
      }
    }
  }

  if (sourceRecords.length === 0) {
    return c.json({
      success: true,
      total: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      targetTenantIds,
    });
  }

  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  // 2. Execute synchronization across target subsidiary tenants
  const matchCol = cols[matchField] ? matchField : (cols.name ? "name" : (cols.slug ? "slug" : "id"));

  await runTransaction(c, async (tx: any) => {
    for (const targetId of targetTenantIds) {
      for (const src of sourceRecords) {
        // Check for existing record in target tenant by matchCol
        let existing: any = null;
        if (cols[matchCol] && src[matchCol] !== undefined && src[matchCol] !== null) {
          existing = await tx.findFirst(config.table, {
            where: () => ops.and(
              ops.eq(tenantCol, targetId),
              ops.eq(cols[matchCol], src[matchCol])
            ),
          });
        }

        if (existing) {
          if (strategy === "skip") {
            skippedCount++;
            continue;
          }
          if (strategy === "overwrite") {
            const updatePayload: Record<string, any> = { ...src };
            delete updatePayload.id;
            delete updatePayload.createdAt;
            delete updatePayload.updatedAt;
            updatePayload[tenancy.tenantField] = targetId;

            await tx.update(
              config.table,
              existing.id,
              updatePayload as any,
              ops.eq(tenantCol, targetId)
            );
            updatedCount++;
            continue;
          }
        }

        // Create new record in target tenant
        const insertPayload: Record<string, any> = { ...src };
        delete insertPayload.id;
        delete insertPayload.createdAt;
        delete insertPayload.updatedAt;
        insertPayload[tenancy.tenantField] = targetId;

        await tx.insert(config.table, insertPayload as any);
        createdCount++;
      }
    }
  });

  await emitEvent(appContext, "sync-downstream" as any, {
    sourceTenantId: tenancy.tenantVal,
    targetTenantIds,
    total: sourceRecords.length,
    created: createdCount,
    updated: updatedCount,
    skipped: skippedCount,
  }, undefined, tenancy, c);

  return c.json({
    success: true,
    total: sourceRecords.length,
    created: createdCount,
    updated: updatedCount,
    skipped: skippedCount,
    targetTenantIds,
  });
}
