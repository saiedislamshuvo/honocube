import { ApiError } from "../utils/errors.js";
import { parseBatchTransitionBody } from "../core/validation.js";
import { loadBatchRows } from "./batch-shared.js";
import { checkRowAccess } from "../policy/access/permission.js";

/**
 * Batch workflow transition (epic #384 phase 5):
 * `POST /batch-transition { ids: [...], action, reason? }`. Opt-in via
 * `methods: ["batch-transition"]`, mounts only with a workflow configured.
 * Atomic: every record's action is evaluated (from-state, roles,
 * permission, guard, requireChildren) during pipeline preparation before
 * any write, and each update carries a compare-and-swap predicate on its
 * current state — one ineligible or concurrently-changed record fails the
 * whole batch with nothing written.
 */
export async function batchTransitionResources(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, buildRecordPredicate,
    writePipeline, finalize,
  } = deps;

  if (!config.workflow) {
    throw new ApiError(400, "WORKFLOW_NOT_CONFIGURED", "This resource has no workflow configured.");
  }

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-transition");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const parsed = parseBatchTransitionBody(await c.req.json());

  const loadUnits = async (ids: Array<string | number>) => {
    const rows = await loadBatchRows(
      { config, adapter, appContext, tenancy, buildConstraintConditions },
      ids
    );
    // Row authorization before the pipeline: a row the caller may not
    // transition answers 404 like a missing/out-of-scope id (H18), not
    // a 403 existence oracle. Mirrors batch-update. Workflow-state
    // eligibility is still evaluated (and reported) by the pipeline.
    for (const row of rows) {
      await checkRowAccess(checkAccess, appContext, "transition", row);
    }
    const uniqueIds = [...new Set(ids.map(String))].map((s) => ids.find((i) => String(i) === s)!);
    return uniqueIds.map((id, i) => ({
      kind: "update",
      source: "batch",
      authorizeAction: "transition",
      id,
      existing: rows[i],
      data: {},
      predicate: buildRecordPredicate(id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition),
      allowWorkflowTransition: true,
      transitionAction: parsed.action,
      transitionReason: parsed.reason,
      skipValidator: true,
    }));
  };

  const units = await loadUnits(parsed.ids);
  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    units,
    {
      event: (w: any[]) => ({
        type: "batch-transition",
        data: { action: parsed.action },
        ids: w.map(({ unit }: any) => unit.id),
      }),
    }
  );

  const data = await Promise.all(
    written.map(({ record }: any) => finalize(record, appContext, config, c, "detail", tenancy))
  );
  return c.json({ success: true, transitioned: written.length, data });
}
