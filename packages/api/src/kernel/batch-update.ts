import { parseBatchUpdateItemsBody } from "../kernel/validation.js";
import { loadBatchRows, assertBatchSize } from "./batch-shared.js";
import { checkRowAccess } from "../policy/access/permission.js";

/**
 * Batch update through the shared write pipeline: one unit per record,
 * prepared (authorized, FLAC, workflow, validator, re-sanitized) before
 * any write, then executed atomically. Any missing, out-of-scope,
 * unauthorized or locked id fails the whole batch with nothing written —
 * no silent skips and no audit/outbox entries for unwritten rows. The
 * beforeBatchUpdate hook may substitute ids/data; substituted units are
 * loaded and prepared from scratch, so substitution cannot smuggle
 * unchecked rows past policy.
 *
 * Two body modes (epic #384 phase 5): shared patch `{ ids, data }` and
 * per-row patches `{ items: [{ id, data }] }`. Bounded by `maxBatchSize`
 * (default 100). Direct workflow-status writes are rejected by the
 * pipeline — use `POST /batch-transition`.
 */
export async function batchUpdateResources(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, buildRecordPredicate,
    writePipeline, finalize,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-update");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const parsed = parseBatchUpdateItemsBody(await c.req.json());

  const toUnits = async (entries: Array<{ id: string | number; data: any }>) => {
    assertBatchSize(config, entries.length);
    const rows = await loadBatchRows(
      { config, adapter, appContext, tenancy, buildConstraintConditions },
      entries.map((e) => e.id)
    );
    const rowById = new Map(rows.map((r: any) => [String(r.id), r]));
    // Row authorization before the pipeline's OCC checks; a row the
    // caller may not update answers 404 like a missing id (H18).
    for (const row of rows) {
      await checkRowAccess(checkAccess, appContext, "update", row);
    }
    return entries.map(({ id, data }) => ({
      kind: "update",
      source: "batch",
      authorizeAction: "update",
      id,
      existing: rowById.get(String(id)),
      data: { ...data },
      relationsData: data,
      predicate: buildRecordPredicate(id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition),
      // Per-record hooks run for batch units exactly as for a
      // single PATCH (true-gaps v3): in per-row mode the batch
      // hook cannot see each patch, so guards belong here.
      beforeHook: config.hooks?.beforeUpdate
        ? async (tx: any, stmts: any[], hookedData: any) =>
            config.hooks.beforeUpdate(id, hookedData, c, tx, appContext, stmts)
        : undefined,
      afterHook: config.hooks?.afterUpdate
        ? async (tx: any, record: any) => config.hooks.afterUpdate(record, c, tx, appContext)
        : undefined,
    }));
  };

  const initialEntries = parsed.mode === "per-row"
    ? parsed.items
    : parsed.ids.map((id) => ({ id, data: parsed.data }));
  const units = await toUnits(initialEntries);
  let finalIds = initialEntries.map((e) => e.id);
  let finalData = parsed.mode === "shared" ? parsed.data : undefined;

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    units,
    {
      beforeAll: config.hooks?.beforeBatchUpdate
        ? async (tx: any, stmts: any[]) => {
            const hooked = await config.hooks.beforeBatchUpdate(
              initialEntries.map((e) => e.id),
              parsed.mode === "shared" ? parsed.data : undefined,
              c, tx, appContext, stmts
            );
            if (!hooked) return undefined;
            const entries = Array.isArray(hooked.items)
              ? hooked.items
              : (hooked.ids as Array<string | number>).map((id) => ({ id, data: hooked.data }));
            finalIds = entries.map((e: any) => e.id);
            finalData = hooked.data;
            return toUnits(entries);
          }
        : undefined,
      afterAll: config.hooks?.afterBatchUpdate
        ? async (tx: any, writtenUnits: any[]) =>
            config.hooks.afterBatchUpdate(writtenUnits.map((w) => w.unit.id), c, tx, appContext)
        : undefined,
      event: (_written: any[]) => ({ type: "batch-update", data: finalData, ids: finalIds }),
    }
  );

  const data = finalize
    ? await finalize(written.map(({ record }: any) => record), appContext, config, c, "detail", tenancy)
    : written.map(({ record }: any) => record);
  return c.json({ success: true, updated: written.filter((w: any) => !w.unit.noop).length, data });
}
