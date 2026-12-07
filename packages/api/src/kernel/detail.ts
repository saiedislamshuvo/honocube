import { ApiError } from "../utils/errors.js";
import { buildVersionEtag, isNotModified } from "../utils/occ.js";

/**
 * Dependencies shared by detail (id) and slug lookup. Same composed policy and
 * data access as list; OCC etag handling is the only detail-specific piece.
 */
export interface DetailDeps {
  getAdapter(c: any): any;
  getContext(c: any): Promise<any>;
  checkRateLimit(c: any, appContext: any): Promise<void>;
  checkAccess(appContext: any, action: "detail", record?: any): Promise<void>;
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
 * Fetches a single record by id, applying tenancy/scope, caching, response
 * projection and optimistic-concurrency ETag handling.
 */
export async function detailResource(deps: DetailDeps, c: any, id: string) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);

  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  const cacheKey = getCacheKey(c, "detail", id, appContext, tenancy.tenantVal, tenancy.isBypassed);
  if (cacheKey) {
    const cached = await globalConfig!.cache!.get(cacheKey);
    if (cached) return c.json(cached);
  }

  if (config.hooks?.beforeFetch) {
    await config.hooks.beforeFetch(c, { detailId: id }, appContext);
  }

  const withTree = resolveWith("detail");
  const queryKey = config.queryKey ?? config.name;
  const row = await adapter.findFirst(config.table, {
    where: (cols: any, ops: any) => {
      const { and, eq, isNull } = ops;
      const conditions = [eq(cols.id, id)];
      if (tenancy.tenantCondition) conditions.push(tenancy.tenantCondition);
      if (config.softDelete) conditions.push(isNull(cols[config.softDelete]));
      if (config.scope) {
        const scoped = config.scope(cols, ops, appContext);
        if (scoped) conditions.push(scoped);
      }
      return conditions.length > 1 ? and(...conditions) : conditions[0];
    },
    with: withTree,
    queryKey
  });

  if (!row) throw ApiError.notFound();

  await checkAccess(appContext, "detail", row);

  let resultRow: any = row;
  if (config.hooks?.afterFetch) {
    const after = await config.hooks.afterFetch([row], c, appContext);
    if (after && after.length > 0) {
      resultRow = after[0];
    }
  }

  const response = {
    success: true,
    data: await finalize(resultRow, appContext, config, c, "detail", tenancy)
  };

  if (versionControl) {
    const currentVersion = (resultRow as any)?.[versionControl.field];
    if (currentVersion !== undefined && currentVersion !== null) {
      c.header("ETag", buildVersionEtag(currentVersion));
      const ifNoneMatch = c.req.header("If-None-Match") || c.req.header("if-none-match");
      if (isNotModified(ifNoneMatch, currentVersion)) {
        return c.body(null, 304);
      }
    }
  }

  if (cacheKey) {
    await globalConfig!.cache!.set(cacheKey, response, config.cache?.ttl);
  }

  return c.json(response);
}

/**
 * Fetches a record by a configured slug field — the same read pipeline as
 * detail, keyed on the slug column rather than `id`.
 */
export async function slugResource(deps: DetailDeps, c: any, slugField: string, value: string) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);

  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  const cacheKey = getCacheKey(c, `detail:${slugField}`, value, appContext, tenancy.tenantVal, tenancy.isBypassed);
  if (cacheKey) {
    const cached = await globalConfig!.cache!.get(cacheKey);
    if (cached) return c.json(cached);
  }

  if (config.hooks?.beforeFetch) {
    await config.hooks.beforeFetch(c, { detailId: value, slug: slugField }, appContext);
  }

  const withTree = resolveWith("slug");
  const queryKey = config.queryKey ?? config.name;

  const row = await adapter.findFirst(config.table, {
    where: (cols: any, ops: any) => {
      const { and, eq, isNull } = ops;
      const conditions = [eq(cols[slugField], value)];
      if (tenancy.tenantCondition) conditions.push(tenancy.tenantCondition);
      if (config.softDelete) conditions.push(isNull(cols[config.softDelete]));
      if (config.scope) {
        const scoped = config.scope(cols, ops, appContext);
        if (scoped) conditions.push(scoped);
      }
      return conditions.length > 1 ? and(...conditions) : conditions[0];
    },
    with: withTree,
    queryKey
  });

  if (!row) throw ApiError.notFound();

  await checkAccess(appContext, "detail", row);

  let resultRow: any = row;
  if (config.hooks?.afterFetch) {
    const after = await config.hooks.afterFetch([row], c, appContext);
    if (after && after.length > 0) {
      resultRow = after[0];
    }
  }

  const response = {
    success: true,
    data: await finalize(resultRow, appContext, config, c, "detail", tenancy)
  };

  if (versionControl) {
    const currentVersion = (resultRow as any)?.[versionControl.field];
    if (currentVersion !== undefined && currentVersion !== null) {
      c.header("ETag", buildVersionEtag(currentVersion));
      const ifNoneMatch = c.req.header("If-None-Match") || c.req.header("if-none-match");
      if (isNotModified(ifNoneMatch, currentVersion)) {
        return c.body(null, 304);
      }
    }
  }

  if (cacheKey) {
    await globalConfig!.cache!.set(cacheKey, response, config.cache?.ttl);
  }

  return c.json(response);
}
