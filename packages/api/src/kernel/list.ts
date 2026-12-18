import { ApiError } from "../utils/errors.js";
import {
  sanitizeFts5Query,
  resolveSearchStrategy,
  buildFts5OrderExpression,
  buildFts5Subquery,
  buildTsvectorCondition,
} from "../search/engine.js";
import { parseLimit, parsePage } from "./pagination.js";
import { deniedReadFields } from "../policy/access/field.js";
import { resolveTrashedAccess } from "./trashed.js";
import { fromBase64Url, toBase64Url } from "./cursor.js";

/**
 * Dependencies for the list operation. These are the closures the factory
 * already composes (adapter, policy, tenancy, cache, search, response), passed
 * in so the operation can live in the kernel without the resource closure.
 */
export interface ListDeps {
  getAdapter(c: any): any;
  getContext(c: any): Promise<any>;
  checkRateLimit(c: any, appContext: any): Promise<void>;
  checkAccess(appContext: any, action: "list"): Promise<void>;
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
}

/**
 * Lists resource rows. Applies tenancy/scope, search, filtering, keyset or
 * offset pagination, and response projection, through the injected policy.
 */
export async function listResources(deps: ListDeps, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, getCacheKey, resolveWith, finalize,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "list");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  // Trash view: ?trashed=true lists only soft-deleted records, and only
  // for callers passing the restore permission check.
  const trashedOnly = await resolveTrashedAccess(config, c, appContext, checkAccess as any);
  const deniedFields = await deniedReadFields(config, globalConfig, appContext);
  const searchFields = ((config.search?.fields || []) as string[]).filter((f) => !deniedFields.has(f));

  // Trashed reads bypass the response cache: permission to see trash can
  // be revoked while a cached trash view would still be fresh.
  const cacheKey = trashedOnly ? null : getCacheKey(c, "list", undefined, appContext, tenancy.tenantVal, tenancy.isBypassed);
  if (cacheKey) {
    const cached = await globalConfig!.cache!.get(cacheKey);
    if (cached) return c.json(cached);
  }

  if (config.hooks?.beforeFetch) {
    await config.hooks.beforeFetch(c, { list: true }, appContext);
  }

  const queryParams = c.req.query();
  const maxLimit = config.pagination?.maxLimit ?? 100;
  const requestedLimit = parseLimit(queryParams.limit, maxLimit);
  const limit = Math.min(requestedLimit ?? config.pagination?.defaultLimit ?? 20, maxLimit);

  const rawCursor = queryParams.cursor || queryParams.after || queryParams.before;
  const paginationType = config.pagination?.type ?? "both";

  if (paginationType === "cursor" && queryParams.page !== undefined && !rawCursor) {
    throw new ApiError(400, "PAGINATION_TYPE_MISMATCH", `Resource '${config.name}' is configured for cursor-based pagination only. Use 'cursor', 'after', or 'before' instead of 'page'.`);
  }
  if (paginationType === "offset" && rawCursor) {
    throw new ApiError(400, "PAGINATION_TYPE_MISMATCH", `Resource '${config.name}' is configured for offset-based pagination only. Use 'page' instead of 'cursor'.`);
  }

  const isCursorRequest = Boolean(rawCursor) || Boolean(queryParams.direction) || (paginationType === "cursor" && queryParams.page === undefined);

  let direction: "next" | "prev" = "next";
  if (queryParams.before) {
    direction = "prev";
  } else if (queryParams.after) {
    direction = "next";
  } else if (queryParams.direction?.toLowerCase() === "prev") {
    direction = "prev";
  }

  let cursorObj: Record<string, any> | undefined = undefined;
  if (rawCursor) {
    try {
      const jsonStr = fromBase64Url(rawCursor);
      const parsed = JSON.parse(jsonStr);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Invalid format");
      }
      cursorObj = parsed;
    } catch {
      throw new ApiError(400, "INVALID_CURSOR", "The provided pagination cursor is invalid or malformed.");
    }
  }

  let page: number | undefined = undefined;
  let offset: number | undefined = undefined;
  if (!rawCursor && paginationType !== "cursor") {
    page = parsePage(queryParams.page) ?? 1;
    offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) {
      throw new ApiError(400, "INVALID_PAGINATION", `Invalid 'page': the resulting offset is not a valid number.`, { page: queryParams.page, limit });
    }
  }

  const defaultSortConfig = config.defaultSort ? (Array.isArray(config.defaultSort) ? config.defaultSort[0] : config.defaultSort) : undefined;
  const cursorCol = config.pagination?.cursorColumn;
  const sortField: string = queryParams.sort || defaultSortConfig?.field || cursorCol || "id";
  const sortDirection: "asc" | "desc" = queryParams.order?.toLowerCase() === "asc" ? "asc" : (defaultSortConfig?.direction ?? "desc");
  if (queryParams.sort && deniedFields.has(queryParams.sort)) {
    throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${queryParams.sort}' is not readable on resource '${config.name}'.`);
  }
  const isComposite = sortField !== "id";

  let sqlOrderBy: any;
  if (isCursorRequest) {
    if (direction === "next") {
      sqlOrderBy = isComposite
        ? [{ field: sortField, direction: sortDirection }, { field: "id", direction: sortDirection }]
        : [{ field: "id", direction: sortDirection }];
    } else {
      const invDirection: "asc" | "desc" = sortDirection === "desc" ? "asc" : "desc";
      sqlOrderBy = isComposite
        ? [{ field: sortField, direction: invDirection }, { field: "id", direction: invDirection }]
        : [{ field: "id", direction: invDirection }];
    }
  } else {
    sqlOrderBy = config.defaultSort ?? { field: "id", direction: "desc" };
  }

  const q = queryParams.q;
  const dialect: "postgresql" | "mysql" | "sqlite" = (adapter.getDialect?.() as any) ?? "sqlite";
  const searchStrategy = resolveSearchStrategy(config.search, dialect);
  const isFtsActive = !!(q && config.search && (searchStrategy === "fts5" || searchStrategy === "tsvector"));
  const isRelevanceSort = queryParams.sort === "relevance";

  if (q && config.search && searchStrategy === "fts5" && config.search.virtualTable?.tableName) {
    const sanitizedQ = sanitizeFts5Query(q);
    const shouldRank = config.search.virtualTable.ranking !== false;
    if (isRelevanceSort || (!queryParams.sort && !config.defaultSort && shouldRank)) {
      const cols = adapter.getColumns(config.table) as Record<string, any>;
      const sqlTag = adapter.getSql();
      const bm25Expr = buildFts5OrderExpression(
        config.search.virtualTable.tableName,
        config.search.virtualTable.weights,
        searchFields,
        sanitizedQ, cols.id, sqlTag
      );
      if (bm25Expr) sqlOrderBy = { raw: bm25Expr, direction: "asc" };
    }
  }

  const withTree = resolveWith("list");

  const buildSearchSubqueries = (forceLike = false) => {
    const subqueries: any[] = [];
    if (!q || !config.search) return subqueries;
    const currentStrategy = forceLike ? "like" : searchStrategy;
    const ops = adapter.getOperators();
    const sqlTag = adapter.getSql();
    const cols = adapter.getColumns(config.table) as Record<string, any>;

    if (currentStrategy === "fts5" && config.search.virtualTable?.tableName) {
      const sanitizedQ = sanitizeFts5Query(q);
      if (sanitizedQ) {
        subqueries.push(buildFts5Subquery(
          config.search.virtualTable.tableName, sanitizedQ, config.search.virtualTable.weights,
          searchFields, sqlTag
        ));
      }
    } else if (currentStrategy === "tsvector") {
      const tsCondition = buildTsvectorCondition(config.search.tsvector, searchFields, q, cols, sqlTag);
      const searchConds = [tsCondition];
      if (tenancy.tenantCondition) searchConds.push(tenancy.tenantCondition);
      const localSubquery = adapter.getDb()
        .select({ id: adapter.getColumn(config.table as any, "id") })
        .from(config.table).where(ops.and(...searchConds));
      subqueries.push(localSubquery);
    } else {
      if (searchFields.length > 0) {
        const searchConds = [ops.or(...searchFields.map((f: string) => ops.like(adapter.getColumn(config.table as any, f), `%${q}%`)))];
        if (tenancy.tenantCondition) searchConds.push(tenancy.tenantCondition);
        const localSubquery = adapter.getDb()
          .select({ id: adapter.getColumn(config.table as any, "id") })
          .from(config.table).where(ops.and(...searchConds));
        subqueries.push(localSubquery);
      }
    }

    if (config.search.relations) {
      for (const relName of config.search.relations) {
        const oneRel = config.relations?.one?.find((r: any) => r.name === relName);
        if (oneRel && oneRel.search) {
          const relSubquery = adapter.getDb()
            .select({ parentId: adapter.getColumn(config.table as any, oneRel.foreignKey) })
            .from(config.table)
            .innerJoin(oneRel.table, ops.eq(adapter.getColumn(oneRel.table, oneRel.referenceKey), adapter.getColumn(config.table as any, oneRel.foreignKey)))
            .where(ops.or(...oneRel.search.map((f: string) => ops.like(adapter.getColumn(oneRel.table, f), `%${q}%`))));
          subqueries.push(relSubquery);
        }

        const manyRel = config.relations?.many?.find((r: any) => r.name === relName);
        if (manyRel && manyRel.search) {
          const relSubquery = adapter.getDb()
            .select({ parentId: adapter.getColumn(manyRel.table, manyRel.foreignKey) })
            .from(manyRel.table)
            .where(ops.or(...manyRel.search.map((f: string) => ops.like(adapter.getColumn(manyRel.table, f), `%${q}%`))));
          subqueries.push(relSubquery);
        }

        const pivotRel = config.relations?.pivots?.find((r: any) => r.name === relName);
        if (pivotRel && pivotRel.search && pivotRel.targetTable) {
          const relSubquery = adapter.getDb()
            .select({ parentId: adapter.getColumn(pivotRel.table, pivotRel.foreignKey) })
            .from(pivotRel.table)
            .innerJoin(pivotRel.targetTable, ops.eq(adapter.getColumn(pivotRel.targetTable, pivotRel.targetReferenceKey), adapter.getColumn(pivotRel.table, pivotRel.referenceKey)))
            .where(ops.or(...pivotRel.search.map((f: string) => ops.like(adapter.getColumn(pivotRel.targetTable, f), `%${q}%`))));
          subqueries.push(relSubquery);
        }
      }
    }
    return subqueries;
  };

  const buildBaseWhere = (forceLike = false) => {
    const subqueries = buildSearchSubqueries(forceLike);
    return (cols: any, ops: any) => {
      const { and, eq, like, gt, gte, lt, lte, isNull, isNotNull, or } = ops;
      const conditions: any[] = [];
      if (tenancy.tenantCondition) conditions.push(tenancy.tenantCondition);
      if (config.softDelete) conditions.push(trashedOnly ? isNotNull(cols[config.softDelete]) : isNull(cols[config.softDelete]));
      if (config.scope) {
        const scoped = config.scope(cols, ops, appContext);
        if (scoped) conditions.push(scoped);
      }
      if (subqueries.length > 0) {
        const sqlTag = adapter.getSql();
        conditions.push(or(...subqueries.map((sq: any) => sqlTag`${cols.id} IN (${sq})`)));
      } else if (q && config.search) {
        conditions.push(eq(cols.id, -1));
      }

      const allowedFilters = config.filter?.allow || [];
      for (const [key, value] of Object.entries(queryParams)) {
        if (["limit", "page", "q", "sort", "order", "cursor", "after", "before", "direction", "trashed"].includes(key)) continue;
        if (value === "" || value == null) continue;
        const rangeMatch = key.match(/^(.+)__(gte|lte|gt|lt|like)$/);
        let field: string = key;
        let op = eq;
        if (rangeMatch) {
          const [, f, suffix] = rangeMatch;
          field = f!;
          if (suffix === "gte") op = gte;
          else if (suffix === "lte") op = lte;
          else if (suffix === "gt") op = gt;
          else if (suffix === "lt") op = lt;
          else if (suffix === "like") op = like;
        }
        if (deniedFields.has(field as string)) continue;
        if (allowedFilters.length > 0 && !allowedFilters.includes(field as string)) continue;
        if (cols[field]) {
          const finalValue = op === like ? `%${value}%` : value;
          conditions.push(op(cols[field], finalValue));
        }
      }
      return conditions.length > 0 ? and(...conditions) : undefined;
    };
  };

  const buildDataWhere = (forceLike = false) => {
    const base = buildBaseWhere(forceLike);
    return (cols: any, ops: any) => {
      const baseCond = base(cols, ops);
      if (!cursorObj) return baseCond;
      const isForward = direction === "next";
      const isDesc = sortDirection === "desc";
      let keysetCond: any;
      if (!isComposite) {
        const cursorId = cursorObj.id;
        if (cursorId == null) throw new ApiError(400, "INVALID_CURSOR", "Cursor is missing required 'id' field.");
        if (isForward) {
          keysetCond = isDesc ? ops.lt(cols.id, cursorId) : ops.gt(cols.id, cursorId);
        } else {
          keysetCond = isDesc ? ops.gt(cols.id, cursorId) : ops.lt(cols.id, cursorId);
        }
      } else {
        const cursorVal = cursorObj[sortField];
        const cursorId = cursorObj.id;
        if (cursorVal === undefined || cursorId == null) {
          throw new ApiError(400, "INVALID_CURSOR", `Cursor is missing required '${sortField}' or 'id' field.`);
        }
        if (isForward) {
          keysetCond = isDesc
            ? ops.or(ops.lt(cols[sortField], cursorVal), ops.and(ops.eq(cols[sortField], cursorVal), ops.lt(cols.id, cursorId)))
            : ops.or(ops.gt(cols[sortField], cursorVal), ops.and(ops.eq(cols[sortField], cursorVal), ops.gt(cols.id, cursorId)));
        } else {
          keysetCond = isDesc
            ? ops.or(ops.gt(cols[sortField], cursorVal), ops.and(ops.eq(cols[sortField], cursorVal), ops.gt(cols.id, cursorId)))
            : ops.or(ops.lt(cols[sortField], cursorVal), ops.and(ops.eq(cols[sortField], cursorVal), ops.lt(cols.id, cursorId)));
        }
      }
      return baseCond ? ops.and(baseCond, keysetCond) : keysetCond;
    };
  };

  const baseWhere = buildBaseWhere(false);
  const dataWhere = buildDataWhere(false);
  const queryKey = config.queryKey ?? config.name;
  const fetchLimit = isCursorRequest ? limit + 1 : limit;

  let rawRows: any[];
  let total: number;
  try {
    [rawRows, total] = await Promise.all([
      adapter.findMany(config.table, { limit: fetchLimit, offset, orderBy: sqlOrderBy, where: cursorObj ? dataWhere : baseWhere, with: withTree, queryKey }),
      adapter.count(config.table, baseWhere)
    ]);
  } catch (err: any) {
    if (isFtsActive) {
      console.warn(`[HonoCube Search] Full-text search failed (${err.message}), falling back to LIKE search.`);
      const fallbackBaseWhere = buildBaseWhere(true);
      const fallbackDataWhere = buildDataWhere(true);
      const fallbackOrderBy = config.defaultSort ?? { field: "id", direction: "desc" };
      [rawRows, total] = await Promise.all([
        adapter.findMany(config.table, { limit: fetchLimit, offset, orderBy: fallbackOrderBy, where: cursorObj ? fallbackDataWhere : fallbackBaseWhere, with: withTree, queryKey }),
        adapter.count(config.table, fallbackBaseWhere)
      ]);
    } else {
      throw err;
    }
  }

  let hasNext = false;
  let hasPrev = false;
  let pageRows: any[] = rawRows;
  if (isCursorRequest) {
    const hasExtra = rawRows.length > limit;
    pageRows = hasExtra ? rawRows.slice(0, limit) : rawRows;
    if (direction === "next") {
      hasNext = hasExtra;
      hasPrev = Boolean(rawCursor);
    } else {
      hasPrev = hasExtra;
      hasNext = true;
      pageRows.reverse();
    }
  } else {
    const curPage = page ?? 1;
    hasPrev = curPage > 1;
    hasNext = (curPage * limit) < total;
  }

  let resultRows = pageRows;
  if (config.hooks?.afterFetch) {
    resultRows = await config.hooks.afterFetch(pageRows as any[], c, appContext);
  }

  const encodeCursor = (record: any) => {
    const payload: Record<string, any> = { id: record.id };
    if (isComposite && record[sortField] !== undefined) payload[sortField] = record[sortField];
    return toBase64Url(JSON.stringify(payload));
  };

  const nextCursor = (hasNext && resultRows.length > 0) ? encodeCursor(resultRows[resultRows.length - 1]) : null;
  const prevCursor = (hasPrev && resultRows.length > 0) ? encodeCursor(resultRows[0]) : null;
  const includeCursorMeta = Boolean(rawCursor) || Boolean(queryParams.direction) || paginationType === "cursor";
  const includeOffsetMeta = page !== undefined && paginationType !== "cursor" && !rawCursor;
  const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;

  const meta: Record<string, any> = {
    total,
    ...(includeOffsetMeta ? { page, limit, totalPages } : { limit }),
    ...(includeCursorMeta ? { nextCursor, prevCursor, hasNext, hasPrev } : {})
  };

  const response = {
    success: true,
    data: await Promise.all(resultRows.map(r => finalize(r, appContext, config, c, "list", tenancy))),
    meta
  };

  if (cacheKey) {
    await globalConfig!.cache!.set(cacheKey, response, config.cache?.ttl);
  }

  return c.json(response);
}
