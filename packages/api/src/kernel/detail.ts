import { ApiError } from "../utils/errors.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import { buildVersionEtag, isNotModified } from "../utils/occ.js";
import { allowedWorkflowActions } from "../policy/workflow.js";
import { resolveTrashedAccess } from "./trashed.js";

export interface DetailDeps {
  getAdapter(c: any): any;
  getContext(c: any): Promise<any>;
  checkRateLimit(c: any, appContext: any): Promise<void>;
  checkAccess(appContext: any, action: "detail", record?: any, options?: any): Promise<void>;
  resolveTenancyContext(c: any, appContext: any, adapter: any): Promise<any>;
  getCacheKey(
    c: any, type: string, id: any, appContext: any, tenantVal?: any, isBypassed?: boolean
  ): string | null;
  config: any;
  globalConfig: any;
  resolveWith(target: "list" | "detail" | "slug"): any;
  finalize(
    row: any, appContext: any, config: any, c: any,
    method: "list" | "detail", tenancy: any
  ): Promise<any>;
  versionControl: { field: string; strategy: "optimistic" } | undefined;
}

/**
 * Detail/slug reads have one authoritative lookup and projection pipeline.
 * A cache hit may reuse a stored HTTP response only after a current database
 * read and current caller authorization; the cached source snapshot must not
 * be the authorization evidence.
 */
async function readDetail(
  deps: DetailDeps,
  c: any,
  selector: { field: "id" } | { field: string; slug: true },
  value: string
) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  // Record-independent authorization before load (H18): denied callers
  // get the same answer for existing and missing ids.
  await checkAccessPreload(checkAccess as any, appContext, "detail");
  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  const isSlug = "slug" in selector;
  // ?trashed=true (restore permission required) also finds trashed rows.
  const includeTrashed = !isSlug && await resolveTrashedAccess(config, c, appContext, checkAccess as any);
  const cacheKey = includeTrashed ? null : getCacheKey(
    c,
    isSlug ? `detail:${selector.field}` : "detail",
    value,
    appContext,
    tenancy.tenantVal,
    tenancy.isBypassed
  );
  const cached = cacheKey ? await globalConfig.cache.get(cacheKey) : undefined;

  // Cache lookup is intentionally an optimization for metadata/invalidation,
  // never a substitute for loading current source data and its relations.
  if (config.hooks?.beforeFetch) {
    await config.hooks.beforeFetch(
      c,
      isSlug ? { detailId: value, slug: selector.field } : { detailId: value },
      appContext
    );
  }

  const row = await adapter.findFirst(config.table, {
    where: (cols: any, ops: any) => {
      const { and, eq, isNull } = ops;
      const conditions = [eq(cols[selector.field], value)];
      if (tenancy.tenantCondition) conditions.push(tenancy.tenantCondition);
      if (config.softDelete && !includeTrashed) conditions.push(isNull(cols[config.softDelete]));
      if (config.scope) {
        const scoped = config.scope(cols, ops, appContext);
        if (scoped) conditions.push(scoped);
      }
      return conditions.length > 1 ? and(...conditions) : conditions[0];
    },
    with: resolveWith(isSlug ? "slug" : "detail"),
    queryKey: config.queryKey ?? config.name,
  });

  if (!row) throw ApiError.notFound();
  await checkRowAccess(checkAccess as any, appContext, "detail", row);

  let resultRow = row;
  if (config.hooks?.afterFetch) {
    const after = await config.hooks.afterFetch([row], c, appContext);
    if (after && after.length > 0) resultRow = after[0];
  }

  if (versionControl) {
    const currentVersion = resultRow?.[versionControl.field];
    if (currentVersion !== undefined && currentVersion !== null) {
      c.header("ETag", buildVersionEtag(currentVersion));
      const ifNoneMatch = c.req.header("If-None-Match") || c.req.header("if-none-match");
      if (isNotModified(ifNoneMatch, currentVersion)) return c.body(null, 304);
    }
  }

  // Store the fully projected response only after fresh authorization. This
  // preserves the cache contract without placing an untracked private object
  // in it or relying on cached data as proof of current access.
  const data = await finalize(resultRow, appContext, config, c, "detail", tenancy);
  // Server-computed workflow actions for this caller/record (detail only,
  // epic #384 phase 5) — frontends render transition buttons from this
  // instead of duplicating the machine. Only when the transition endpoint
  // is opted in.
  if (
    !isSlug && config.workflow &&
    Array.isArray(config.methods) && config.methods.includes("transition") &&
    data && typeof data === "object"
  ) {
    data.allowedActions = await allowedWorkflowActions(globalConfig, config, row, appContext);
  }
  const response = { success: true, data };
  if (cacheKey) await globalConfig.cache.set(cacheKey, response, config.cache?.ttl);
  return c.json(response);
}

/** Fetches a single current record by id, applying every read policy. */
export async function detailResource(deps: DetailDeps, c: any, id: string) {
  return readDetail(deps, c, { field: "id" }, id);
}

/** Fetches a single current record by slug through the same read pipeline. */
export async function slugResource(deps: DetailDeps, c: any, slugField: string, value: string) {
  return readDetail(deps, c, { field: slugField, slug: true }, value);
}
