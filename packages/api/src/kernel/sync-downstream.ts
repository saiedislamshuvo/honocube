import { ApiError } from "../utils/errors.js";
import { evaluateFieldRule } from "../policy/access/field.js";

/**
 * Synchronizes master data from a parent tenant to its subsidiary
 * tenants through the shared write pipeline: each target row is a
 * create/update unit with a tenant override, so FLAC, workflow locks,
 * tenant stamping, audit (metadata.source = "sync"), outbox, search and
 * cache invalidation apply exactly as on any other write. Source rows
 * are read-projected (FLAC read rules) and individually authorized
 * before copying; workflow status, version and soft-delete state are
 * never copied across tenants.
 */
export async function syncDownstreamResource(deps: any, c: any) {
  const { config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, writePipeline, versionControl } = deps;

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
    throw new ApiError(403, "DOWNSTREAM_SYNC_UNAUTHORIZED", "Downstream synchronization requires an authoritative subsidiary resolver.");
  }
  const allowedSubs = await globalConfig.tenancy.hierarchy.getSubsidiaryIds(tenancy.tenantVal, c, appContext);
  const allowedSubStrings = new Set(allowedSubs.map(String));
  for (const tid of targetTenantIds) {
    if (!allowedSubStrings.has(String(tid))) {
      throw new ApiError(403, "FORBIDDEN", `Target tenant '${tid}' is not a subsidiary of company '${tenancy.tenantVal}'.`);
    }
  }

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
    return c.json({ success: true, total: 0, created: 0, updated: 0, skipped: 0, targetTenantIds });
  }

  const matchCol = cols[matchField] ? matchField : (cols.name ? "name" : (cols.slug ? "slug" : "id"));
  const units: any[] = [];
  let skippedCount = 0;

  for (const targetId of targetTenantIds) {
    for (const src of sourceRecords) {
      let existing: any = null;
      if (cols[matchCol] && src[matchCol] !== undefined && src[matchCol] !== null) {
        existing = await adapter.findFirst(config.table, {
          where: () => ops.and(
            ops.eq(tenantCol, targetId),
            ops.eq(cols[matchCol], src[matchCol])
          ),
        });
      }
      if (existing && strategy === "skip") {
        skippedCount++;
        continue;
      }

      const payload: Record<string, any> = { ...src };
      delete payload.id;
      delete payload.createdAt;
      delete payload.updatedAt;
      if (config.softDelete) delete payload[config.softDelete];
      if (versionControl) delete payload[versionControl.field];
      if (config.workflow) delete payload[config.workflow.field ?? "status"];
      payload[tenancy.tenantField] = targetId;

      if (existing && strategy === "overwrite") {
        units.push({
          kind: "update",
          source: "sync",
          authorize: false, // source row authorized above
          skipValidator: true, // already-validated master data
          tenantOverride: targetId,
          id: existing.id,
          existing,
          data: payload,
          predicate: ops.and(ops.eq(cols.id, existing.id), ops.eq(tenantCol, targetId)),
        });
      } else {
        units.push({
          kind: "create",
          source: "sync",
          authorize: false,
          skipValidator: true,
          tenantOverride: targetId,
          data: payload,
        });
      }
    }
  }

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    units,
    {
      event: (written: any[]) => ({
        type: "sync-downstream",
        data: {
          sourceTenantId: tenancy.tenantVal,
          targetTenantIds,
          total: sourceRecords.length,
          created: writtenCount(written, "create"),
          updated: writtenCount(written, "update"),
          skipped: skippedCount,
        },
        ids: undefined,
      }),
    }
  );

  return c.json({
    success: true,
    total: sourceRecords.length,
    created: writtenCount(written, "create"),
    updated: writtenCount(written, "update"),
    skipped: skippedCount,
    targetTenantIds,
  });
}

function writtenCount(written: Array<{ unit: any }>, kind: string): number {
  return written.filter(({ unit }) => unit.kind === kind).length;
}
