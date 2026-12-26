import { ApiError } from "../utils/errors.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import {
  parseIfMatchToken,
  versionsMatch,
  preconditionFailedError,
  occFailedError,
} from "../policy/occ.js";

/**
 * Updates a single record through the shared write pipeline. Direct
 * workflow-status writes are rejected here; transitions run through
 * `POST /:id/transition` (epic #384 phase 5). The handler keeps row
 * loading (scope/soft-delete/tenancy predicate), OCC header/payload
 * pre-checks, uploads and response shaping; authorization, FLAC,
 * workflow evaluation, hooks, validation, re-sanitization, relations,
 * cascades and effects run in the pipeline.
 */
export async function updateResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, processUploads,
    writePipeline, versionControl, finalize, resolveWith,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  // Authorization before load and before any OCC precondition (C2/H18).
  await checkAccessPreload(checkAccess, appContext, "update");
  const id = c.req.param("id")!;

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );

  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();
  await checkRowAccess(checkAccess, appContext, "update", existingRecord);

  let body = await c.req.json();

  // Optimistic Concurrency Control (OCC) & Precondition Verification
  if (versionControl) {
    const vField = versionControl.field;
    const currentVersion = existingRecord[vField];
    const ifMatchRaw = c.req.header("If-Match") || c.req.header("if-match");
    if (ifMatchRaw) {
      const parsedIfMatch = parseIfMatchToken(ifMatchRaw, currentVersion);
      if (!versionsMatch(currentVersion, parsedIfMatch)) {
        throw preconditionFailedError(currentVersion, parsedIfMatch);
      }
      if (body[vField] === undefined) body[vField] = parsedIfMatch;
    }
    const payloadVersion = body[vField];
    if (payloadVersion !== undefined && !versionsMatch(currentVersion, payloadVersion)) {
      throw occFailedError({
        currentVersion,
        expectedVersion: payloadVersion,
      });
    }
  }

  body = await processUploads(body);

  const unit: any = {
    kind: "update",
    source: "single",
    id,
    existing: existingRecord,
    data: body,
    relationsData: body,
    predicate: recordPredicate,
    requireVersion: Boolean(versionControl),
    beforeHook: config.hooks?.beforeUpdate
      ? async (tx: any, stmts: any[], data: any) => config.hooks.beforeUpdate(id, data, c, tx, appContext, stmts)
      : undefined,
    afterHook: config.hooks?.afterUpdate
      ? async (tx: any, record: any) => config.hooks.afterUpdate(record, c, tx, appContext)
      : undefined,
  };

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    [unit],
    {}
  );
  const record = written[0].record;

  let finalRecord = record;
  const reloadWith = resolveWith("detail");
  if (reloadWith) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (cols: any, { eq }: any) => eq(cols.id, id),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name
    });
    if (reloaded) finalRecord = reloaded;
  }

  if (versionControl) {
    const updatedVersion = (finalRecord as any)?.[versionControl.field];
    if (updatedVersion !== undefined && updatedVersion !== null) {
      c.header("ETag", `W/"${updatedVersion}"`);
    }
  }

  return c.json({
    success: true,
    data: await finalize(finalRecord, appContext, config, c, "detail", tenancy)
  });
}
