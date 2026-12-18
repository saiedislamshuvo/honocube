import { ApiError } from "../utils/errors.js";
import { assertAccessPolicyConfigured } from "../policy/access/permission.js";
import {
  parseIfMatchToken,
  versionsMatch,
  preconditionFailedError,
} from "../utils/occ.js";

/**
 * Deletes a single record through the shared write pipeline. The handler
 * keeps row loading and the OCC If-Match pre-check; per-record
 * authorization, parent/workflow locks, hooks and effects run in the
 * pipeline.
 */
export async function deleteResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit,
    resolveTenancyContext, buildRecordPredicate, writePipeline, versionControl,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  assertAccessPolicyConfigured(config, "delete");
  const id = c.req.param("id")!;
  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );
  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();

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

  const unit: any = {
    kind: "delete",
    source: "single",
    id,
    existing: existingRecord,
    predicate: recordPredicate,
    beforeHook: config.hooks?.beforeDelete
      ? async (tx: any, stmts: any[]) => config.hooks.beforeDelete(id, c, tx, appContext, stmts)
      : undefined,
    afterHook: config.hooks?.afterDelete
      ? async (tx: any) => config.hooks.afterDelete(id, c, tx, appContext)
      : undefined,
  };

  await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    [unit],
    { event: { type: "delete", data: undefined, ids: [id] } }
  );

  return c.json({ success: true });
}
