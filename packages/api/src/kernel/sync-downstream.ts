import { ApiError } from "../utils/errors.js";
import { evaluateFieldRule } from "../policy/access/field.js";
import { projectSystemRecord, systemRestrictedFields } from "./project-system.js";

/** Hard bounds so one request cannot fan out unbounded (H9). */
const MAX_TARGET_TENANTS = 100;
const MAX_RECORD_IDS = 1000;
const MAX_SYNC_UNITS = 1000;

/**
 * Synchronizes master data from a parent tenant to its subsidiary
 * tenants through the shared write pipeline: each target row is a
 * create/update unit with a tenant override, so FLAC, workflow locks,
 * tenant stamping, audit (metadata.source = "sync"), outbox, search and
 * cache invalidation apply exactly as on any other write. Source rows
 * are individually authorized, caller-FLAC-filtered, then projected
 * through the system projector (H9) before copying: hidden fields never
 * cross tenants, FLAC-restricted fields are dropped (never copied as
 * their mask value), and workflow status, version and soft-delete
 * state are never copied. The payload tenant is always the validated
 * subsidiary target, never the source tenant.
 *
 * Authorization is three-layered: the dedicated `sync-downstream`
 * action (roles/permissions/authorize), `create` + `update` access up
 * front (units may do either), and — before any write — every target
 * individually through the same checkAccess/authorize path: a create
 * candidate stamped with the target tenant, the merged candidate for
 * an overwrite, and the existing row for a skip. Any denial fails the
 * whole request with nothing written, so a policy that only allows
 * writing some subsidiaries (or some rows) cannot be bypassed by
 * syncing from a tenant the caller does control.
 */
export async function syncDownstreamResource(deps: any, c: any) {
  const { config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, writePipeline, versionControl } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  // Dedicated action first, then both write operations: units may
  // create in the subsidiary as well as update existing rows (H9).
  // Per-target candidates are authorized again below, before writes.
  await checkAccess(appContext, "sync-downstream");
  await checkAccess(appContext, "update");
  await checkAccess(appContext, "create");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  if (!tenancy.isTenancyActive || !tenancy.tenantVal || Array.isArray(tenancy.tenantVal)) {
    throw new ApiError(400, "INVALID_TENANT", "A single active source tenant is required to synchronize downstream.");
  }

  const body = await c.req.json().catch(() => ({}));
  const {
    recordIds,
    strategy = "overwrite",
    matchField: requestedMatchField,
  } = body as {
    recordIds?: (string | number)[];
    targetTenantIds: (string | number)[];
    strategy?: "overwrite" | "skip" | "clone";
    matchField?: string;
  };
  // Dedupe targets (a repeated subsidiary would double-write) while
  // preserving the caller's id representation for tenant stamping.
  const rawTargets = (body as any).targetTenantIds;
  const targetTenantIds: (string | number)[] = Array.isArray(rawTargets)
    ? [...new Map(rawTargets.map((t: any) => [String(t), t])).values()]
    : rawTargets;

  if (!targetTenantIds || !Array.isArray(targetTenantIds) || targetTenantIds.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "Field 'targetTenantIds' array is required.");
  }
  if (targetTenantIds.length > MAX_TARGET_TENANTS) {
    throw new ApiError(400, "VALIDATION_ERROR",
      `Field 'targetTenantIds' exceeds the limit of ${MAX_TARGET_TENANTS} target tenants per sync.`);
  }
  if (recordIds !== undefined && !Array.isArray(recordIds)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Field 'recordIds' must be an array when provided.");
  }
  if (recordIds && recordIds.length > MAX_RECORD_IDS) {
    throw new ApiError(400, "VALIDATION_ERROR",
      `Field 'recordIds' exceeds the limit of ${MAX_RECORD_IDS} records per sync. Chunk the request.`);
  }
  if (!["overwrite", "skip", "clone"].includes(strategy)) {
    throw new ApiError(400, "VALIDATION_ERROR",
      `Field 'strategy' must be one of: overwrite, skip, clone.`);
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
  if (sourceRecords.length * targetTenantIds.length > MAX_SYNC_UNITS) {
    throw new ApiError(400, "VALIDATION_ERROR",
      `Sync of ${sourceRecords.length} records to ${targetTenantIds.length} tenants exceeds the limit of ${MAX_SYNC_UNITS} record/tenant units. Chunk via 'recordIds'.`);
  }

  // Match field (H9): request-chosen, so it is allowlisted. It must be a
  // real, caller-visible business column — never hidden, FLAC-restricted,
  // the tenant field, or a system field. Matching on a secret would let
  // the caller target/overwrite subsidiary rows by secret equality, and
  // matching on the tenant field can never match (source != target).
  const restricted = systemRestrictedFields(config);
  const forbiddenMatchFields = new Set<string>([
    "id", "createdAt", "updatedAt", tenancy.tenantField,
    ...((config.hidden as string[] | undefined) ?? []),
    ...((config.writeOnly as string[] | undefined) ?? []),
    ...Object.entries((config.fields ?? {}) as Record<string, any>)
      .filter(([, rule]) => rule?.read !== undefined && rule.read !== true)
      .map(([fieldName]) => fieldName),
    ...(config.softDelete ? [config.softDelete] : []),
    ...(versionControl ? [versionControl.field] : []),
    ...(config.workflow ? [config.workflow.field ?? "status"] : []),
  ]);
  let matchCol: string;
  if (requestedMatchField !== undefined) {
    if (typeof requestedMatchField !== "string" || !cols[requestedMatchField] ||
        forbiddenMatchFields.has(requestedMatchField)) {
      throw new ApiError(400, "VALIDATION_ERROR",
        `Field 'matchField' must name a visible business column of '${config.name}'.`);
    }
    matchCol = requestedMatchField;
  } else {
    matchCol = ["code", "name", "slug"].find(
      (f) => cols[f] && !forbiddenMatchFields.has(f)
    ) ?? "id";
  }
  const units: any[] = [];
  // Every target's authorization, collected while planning and run in
  // full before the write pipeline: a denial anywhere fails the whole
  // request with nothing written.
  const targetAuthorizations: Array<{ action: string; record: any }> = [];
  let skippedCount = 0;

  for (const targetId of targetTenantIds) {
    for (const src of sourceRecords) {
      let existing: any = null;
      if (matchCol !== "id" && cols[matchCol] && src[matchCol] !== undefined && src[matchCol] !== null) {
        const conditions: any[] = [
          ops.eq(tenantCol, targetId),
          ops.eq(cols[matchCol], src[matchCol]),
        ];
        // A trashed or out-of-scope subsidiary row is not a match:
        // overwriting it would resurrect/write rows the caller cannot see.
        if (config.softDelete && cols[config.softDelete]) {
          conditions.push(ops.isNull(cols[config.softDelete]));
        }
        if (config.scope) {
          const scoped = config.scope(cols, ops, appContext);
          if (scoped) conditions.push(scoped);
        }
        existing = await adapter.findFirst(config.table, {
          where: () => ops.and(...conditions),
        });
      }
      if (existing && strategy === "skip") {
        // The existing subsidiary row is authorized as a sync target
        // even though nothing is written: a caller with no rights over
        // that row gets the same generic denial as any other target,
        // and the row itself never appears in the response.
        targetAuthorizations.push({ action: "sync-downstream", record: existing });
        skippedCount++;
        continue;
      }

      // System projection (H9): hidden stripped; FLAC-restricted fields
      // dropped outright — a mask is a display value, never data to
      // persist into the subsidiary row.
      const payload: Record<string, any> = projectSystemRecord(config, src);
      for (const fieldName of restricted.keys()) delete payload[fieldName];
      delete payload.id;
      delete payload.createdAt;
      delete payload.updatedAt;
      if (config.softDelete) delete payload[config.softDelete];
      if (versionControl) delete payload[versionControl.field];
      if (config.workflow) delete payload[config.workflow.field ?? "status"];
      payload[tenancy.tenantField] = targetId;

      if (existing && strategy === "overwrite") {
        // Authorize the merged candidate (existing row as the sync
        // would leave it), not just the source row.
        targetAuthorizations.push({
          action: "update",
          record: { ...existing, ...payload },
        });
        units.push({
          kind: "update",
          source: "sync",
          authorize: false, // per-target candidate authorized below
          skipValidator: true, // already-validated master data
          tenantOverride: targetId,
          id: existing.id,
          existing,
          data: payload,
          predicate: ops.and(ops.eq(cols.id, existing.id), ops.eq(tenantCol, targetId)),
          // Bind the version the candidate was authorized against, so
          // a concurrent subsidiary edit conflicts instead of being
          // silently overwritten.
          ...(versionControl
            ? { expectedVersion: existing[versionControl.field] }
            : {}),
        });
      } else {
        // Authorize the create candidate stamped with the target
        // tenant — the row as it would exist in the subsidiary.
        targetAuthorizations.push({ action: "create", record: { ...payload } });
        units.push({
          kind: "create",
          source: "sync",
          authorize: false, // per-target candidate authorized below
          skipValidator: true,
          tenantOverride: targetId,
          data: payload,
        });
      }
    }
  }

  for (const { action, record } of targetAuthorizations) {
    await checkAccess(appContext, action, record);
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
