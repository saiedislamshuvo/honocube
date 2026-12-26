import { ApiError } from "../utils/errors.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import {
  parseIfMatchToken,
  versionsMatch,
  preconditionFailedError,
} from "../policy/occ.js";

/**
 * Deletes a single record through the shared write pipeline. The handler
 * keeps row loading and the OCC If-Match pre-check; per-record
 * authorization, parent/workflow locks, hooks and effects run in the
 * pipeline.
 */
export async function deleteResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, writePipeline, versionControl,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  // Authorization before load and before any OCC precondition (C2/H18).
  await checkAccessPreload(checkAccess, appContext, "delete");
  const id = c.req.param("id")!;
  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );
  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();
  await checkRowAccess(checkAccess, appContext, "delete", existingRecord);

  if (versionControl) {
    const currentVersion = existingRecord[versionControl.field];
    const ifMatchRaw = c.req.header("If-Match") || c.req.header("if-match");
    if (ifMatchRaw) {
      const parsedIfMatch = parseIfMatchToken(ifMatchRaw, currentVersion);
      if (!versionsMatch(currentVersion, parsedIfMatch)) {
        throw preconditionFailedError(currentVersion, parsedIfMatch);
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
