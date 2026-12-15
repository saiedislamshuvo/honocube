/**
 * Creates a record through the shared write pipeline. This handler keeps
 * only routing concerns: rate limit, resource-level access, tenancy
 * resolution, body parsing/uploads, and response shaping. FLAC, workflow
 * initial state, naming series, tenant stamping, hooks, validation,
 * post-validation re-sanitization, relations, outbox/audit/event/search
 * all run in the pipeline, identical to every other write surface.
 */
export async function createResource(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, processUploads, writePipeline,
    finalize, resolveWith,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "create");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  let body = await c.req.json();
  body = await processUploads(body);

  const unit: any = {
    kind: "create",
    source: "single",
    authorize: false, // resource-level create access checked above
    data: body,
    relationsData: body,
    beforeHook: config.hooks?.beforeCreate
      ? async (tx: any, stmts: any[], data: any) => config.hooks.beforeCreate(data, c, tx, appContext, stmts)
      : undefined,
    afterHook: config.hooks?.afterCreate
      ? async (tx: any, record: any) => config.hooks.afterCreate(record, c, tx, appContext)
      : undefined,
  };

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    [unit],
    {}
  );
  const record = written[0].record;

  let finalRecord = record;
  const idCol = (adapter.getColumns(config.table as any) as any).id;
  const recordId = record[idCol.name] || record.id;
  const reloadWith = resolveWith("detail");
  if (reloadWith && recordId) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (cols: any, { eq }: any) => eq(cols.id, recordId),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name
    });
    if (reloaded) finalRecord = reloaded;
  }

  return c.json({
    success: true,
    data: await finalize(finalRecord, appContext, config, c, "detail", tenancy)
  }, 201);
}
