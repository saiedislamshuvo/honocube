import { parseBatchDeleteBody } from "../kernel/validation.js";
import { loadBatchRows } from "./batch-shared.js";
import { checkRowAccess } from "../policy/access/permission.js";

/**
 * Batch delete through the shared write pipeline: one unit per record,
 * atomic — any missing, out-of-scope, unauthorized or locked id fails
 * the whole batch with nothing deleted. Hook-substituted ids are loaded
 * and prepared from scratch. Counts and audit/outbox entries reflect
 * only rows actually deleted.
 */
export async function batchDeleteResources(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, buildRecordPredicate,
    writePipeline,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-delete");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const parsed = parseBatchDeleteBody(await c.req.json());

  const loadUnits = async (ids: Array<string | number>) => {
    const rows = await loadBatchRows(
      { config, adapter, appContext, tenancy, buildConstraintConditions },
      ids
    );
    // Row authorization before the pipeline: a row the caller may not
    // delete answers 404 like a missing/out-of-scope id (H18), not a
    // 403 existence oracle. Mirrors batch-update.
    for (const row of rows) {
      await checkRowAccess(checkAccess, appContext, "delete", row);
    }
    const uniqueIds = [...new Set(ids.map(String))].map((s) => ids.find((i) => String(i) === s)!);
    return uniqueIds.map((id, i) => ({
      kind: "delete",
      source: "batch",
      authorizeAction: "delete",
      id,
      existing: rows[i],
      predicate: buildRecordPredicate(id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition),
      beforeHook: config.hooks?.beforeDelete
        ? async (tx: any, stmts: any[]) => config.hooks.beforeDelete(id, c, tx, appContext, stmts)
        : undefined,
      afterHook: config.hooks?.afterDelete
        ? async (tx: any) => config.hooks.afterDelete(id, c, tx, appContext)
        : undefined,
    }));
  };

  const units = await loadUnits(parsed.ids);
  let finalIds = parsed.ids;

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    units,
    {
      beforeAll: config.hooks?.beforeBatchDelete
        ? async (tx: any, stmts: any[]) => {
            const hookedIds = await config.hooks.beforeBatchDelete(parsed.ids, c, tx, appContext, stmts);
            if (!hookedIds) return undefined;
            finalIds = hookedIds;
            return loadUnits(hookedIds);
          }
        : undefined,
      afterAll: config.hooks?.afterBatchDelete
        ? async (tx: any, writtenUnits: any[]) =>
            config.hooks.afterBatchDelete(writtenUnits.map((w) => w.unit.id), c, tx, appContext)
        : undefined,
      event: () => ({ type: "batch-delete", data: undefined, ids: finalIds }),
    }
  );

  return c.json({ success: true, deleted: written.length });
}
