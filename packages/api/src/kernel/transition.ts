import { ApiError } from "../utils/errors.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import { parseTransitionBody } from "../kernel/validation.js";
import { allowedWorkflowActions } from "../policy/workflow.js";

/**
 * Workflow transition endpoint (epic #384 phase 5):
 * `POST /:id/transition { action, reason?, expectedState?, expectedVersion? }`.
 *
 * The action name is the identity — `approve` and `force-approve` can both
 * target the same state with different roles/guards. No arbitrary field
 * edits ride along (that is PATCH's job, and PATCH now rejects direct
 * status writes). Execution runs through the shared write pipeline with a
 * compare-and-swap predicate on the current state (plus version when
 * versionControl is configured): a concurrent state change answers 409
 * instead of silently overwriting. Audit/outbox/realtime emit the
 * `transition` action with from/to/action/reason metadata.
 *
 * Opt-in via `methods: ["transition"]` and only mounts when a workflow is
 * configured (method registry requiresConfig).
 */
export async function transitionResource(deps: any, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, writePipeline, versionControl,
    finalize, resolveWith,
  } = deps;

  if (!config.workflow) {
    throw new ApiError(400, "WORKFLOW_NOT_CONFIGURED", "This resource has no workflow configured.");
  }

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccessPreload(checkAccess, appContext, "transition");
  const id = c.req.param("id")!;

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );
  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();
  await checkRowAccess(checkAccess, appContext, "transition", existingRecord);

  const body = parseTransitionBody(await c.req.json());

  const data: any = {};
  if (versionControl && body.expectedVersion !== undefined) {
    data[versionControl.field] = body.expectedVersion;
  }

  const unit: any = {
    kind: "update",
    source: "single",
    authorizeAction: "transition",
    id,
    existing: existingRecord,
    data,
    predicate: recordPredicate,
    allowWorkflowTransition: true,
    transitionAction: body.action,
    transitionReason: body.reason,
    expectedState: body.expectedState,
    requireVersion: Boolean(versionControl && body.expectedVersion !== undefined),
    // No payload field edits to validate; auto fields from the transition
    // definition are server-trusted and re-sanitized by the pipeline.
    skipValidator: true,
  };

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    [unit],
    {}
  );
  let record = written[0].record;

  const reloadWith = resolveWith("detail");
  if (reloadWith) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (cols: any, { eq }: any) => eq(cols.id, id),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name,
    });
    if (reloaded) record = reloaded;
  }

  const data2 = await finalize(record, appContext, config, c, "detail", tenancy);
  if (data2 && typeof data2 === "object") {
    data2.allowedActions = await allowedWorkflowActions(globalConfig, config, record, appContext);
  }
  return c.json({ success: true, data: data2 });
}
