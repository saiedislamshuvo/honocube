import { parseBatchCreateBody } from "../core/validation.js";
import { assertBatchSize } from "./batch-shared.js";

/**
 * Batch create (epic #384 phase 5): `POST /batch-create { items: [...] }`.
 * Opt-in via `methods: ["batch-create"]`. Atomic through the shared write
 * pipeline — every item is prepared (authorize, FLAC, workflow initial
 * state, naming series, validator, re-sanitize) before any insert, so one
 * bad item fails the whole batch with nothing written. Bounded by
 * `maxBatchSize` (default 100). Idempotency-Key is honored by the resource
 * idempotency middleware like every other write route.
 */
export async function batchCreateResources(deps: any, c: any) {
  const {
    config, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, processUploads, writePipeline, finalize,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "batch-create");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  const parsed = parseBatchCreateBody(await c.req.json());
  assertBatchSize(config, parsed.items.length);

  const units: any[] = [];
  for (const item of parsed.items) {
    const body = await processUploads({ ...item });
    units.push({
      kind: "create",
      source: "batch",
      authorizeAction: "create",
      data: body,
      relationsData: body,
      beforeHook: config.hooks?.beforeCreate
        ? async (tx: any, stmts: any[], data: any) => config.hooks.beforeCreate(data, c, tx, appContext, stmts)
        : undefined,
      afterHook: config.hooks?.afterCreate
        ? async (tx: any, record: any) => config.hooks.afterCreate(record, c, tx, appContext)
        : undefined,
    });
  }

  const { written } = await writePipeline.executeWrites(
    { c, appContext, adapter, tenancy },
    units,
    {
      seriesTracker: new Map(),
      event: (w: any[]) => ({
        type: "batch-create",
        data: undefined,
        ids: w.map(({ record }: any) => record?.id),
      }),
    }
  );

  const data = await Promise.all(
    written.map(({ record }: any) => finalize(record, appContext, config, c, "detail", tenancy))
  );
  return c.json({ success: true, created: written.length, data }, 201);
}
