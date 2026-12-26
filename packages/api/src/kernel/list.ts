import { ApiError } from "../utils/errors.js";
import {
  sanitizeFts5Query,
  resolveSearchStrategy,
  buildFts5RankedIdQuery,
  buildSearchSubqueries,
  buildLikeCondition,
} from "../data/search/engine.js";
import { parseLimit, parsePage } from "./pagination.js";
import { deniedReadFields } from "../policy/access/field.js";
import { resolveTrashedAccess } from "./trashed.js";
import { fromBase64Url, toBase64Url } from "./cursor.js";
import { coerceForColumn } from "./column-values.js";
import { allowedWorkflowActions } from "../policy/workflow.js";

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
  ): Promise<string | null>;
  config: any;
  globalConfig: any;
  resolveWith(target: "list" | "detail" | "slug"): any;
  finalize(
    row: any, appContext: any, config: any, c: any,
    method: "list" | "detail", tenancy: any,
    options?: { deniedFields?: Set<string> }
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

  const queryParams = c.req.query();
  const q = queryParams.q;
  const dialect: "postgresql" | "mysql" | "sqlite" = (adapter.getDialect?.() as any) ?? "sqlite";
  const searchStrategy = resolveSearchStrategy(config.search, dialect);
  const isRelevanceSort = queryParams.sort === "relevance";
  const rawCursor = queryParams.cursor || queryParams.after || queryParams.before;
  const paginationType = config.pagination?.type ?? "both";
  const isCursorRequest = Boolean(rawCursor) || Boolean(queryParams.direction) || (paginationType === "cursor" && queryParams.page === undefined);

  // Count opt-out: `pagination: { total: "never" }` (server-paved) or
  // `?total=false` (per request) skips the COUNT query entirely. Meta
  // then omits total/totalPages — never fabricated — and hasNext is
  // proved by fetching limit+1 rows. A resource configured "never"
  // cannot be re-enabled by `?total=true`.
  if (queryParams.total !== undefined && queryParams.total !== "true" && queryParams.total !== "false") {
    throw new ApiError(400, "INVALID_PAGINATION",
      `Invalid 'total': expected 'true' or 'false', got '${queryParams.total}'.`,
      { total: queryParams.total });
  }
  const includeTotal = config.pagination?.total !== "never" && queryParams.total !== "false";

  // Relevance ranking is offset-paginated: bm25 rank is not a keyset
  // column, so cursor pages over it would silently skip/duplicate rows.
  // Refuse the combination instead (P0.4), before the cache can answer.
  const sanitizedQ = q ? sanitizeFts5Query(q) : "";
  const rankedSearch = !!(
    q && config.search && searchStrategy === "fts5" &&
    config.search.virtualTable?.tableName && sanitizedQ && searchFields.length > 0 &&
    (isRelevanceSort ||
      (!queryParams.sort && !config.defaultSort && config.search.virtualTable.ranking !== false))
  );
  const maxCandidates = config.search?.virtualTable?.maxCandidates;
  if (rankedSearch && maxCandidates !== undefined &&
      (!Number.isInteger(maxCandidates) || maxCandidates < 1)) {
    throw new ApiError(500, "INVALID_SEARCH_CONFIG",
      `Resource '${config.name}': search.virtualTable.maxCandidates must be a positive integer.`);
  }
  if ((isRelevanceSort || rankedSearch) && isCursorRequest) {
    throw new ApiError(400, "RELEVANCE_CURSOR_UNSUPPORTED",
      `Resource '${config.name}': relevance-ranked search cannot be combined with cursor pagination. Use 'page'/'limit', or sort by a field (e.g. 'sort=id') for cursor pages.`);
  }

  // Trashed reads bypass the response cache: permission to see trash can
  // be revoked while a cached trash view would still be fresh. So do
  // workflow lists: each row carries caller-specific allowedActions
  // (roles/permissions/guards), which a shared cache must not replay
  // to another caller.
  const attachAllowedActions = Boolean(
    config.workflow &&
    Array.isArray(config.methods) &&
    config.methods.includes("transition")
  );
  const cacheKey =
    trashedOnly || attachAllowedActions
      ? null
      : await getCacheKey(c, "list", undefined, appContext, tenancy.tenantVal, tenancy.isBypassed);
  if (cacheKey) {
    const cached = await globalConfig!.cache!.get(cacheKey);
    if (cached) return c.json(cached);
  }

  if (config.hooks?.beforeFetch) {
    await config.hooks.beforeFetch(c, { list: true }, appContext);
  }

  const maxLimit = config.pagination?.maxLimit ?? 100;
  const requestedLimit = parseLimit(queryParams.limit, maxLimit);
  const limit = Math.min(requestedLimit ?? config.pagination?.defaultLimit ?? 20, maxLimit);

  if (paginationType === "cursor" && queryParams.page !== undefined && !rawCursor) {
    throw new ApiError(400, "PAGINATION_TYPE_MISMATCH", `Resource '${config.name}' is configured for cursor-based pagination only. Use 'cursor', 'after', or 'before' instead of 'page'.`);
  }
  if (paginationType === "offset" && rawCursor) {
    throw new ApiError(400, "PAGINATION_TYPE_MISMATCH", `Resource '${config.name}' is configured for offset-based pagination only. Use 'page' instead of 'cursor'.`);
  }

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
    // NULL placement is part of the keyset contract and identical on
    // every dialect (ASC: NULLS LAST, DESC: NULLS FIRST \u2014 the
    // PostgreSQL convention). Dialect defaults disagree, and without
    // an explicit placement rows with NULL sort values were silently
    // dropped between cursor pages.
    const nullsFor = (dir: "asc" | "desc") => (dir === "asc" ? "last" : "first");
    if (direction === "next") {
      sqlOrderBy = isComposite
        ? [{ field: sortField, direction: sortDirection, nulls: nullsFor(sortDirection) }, { field: "id", direction: sortDirection }]
        : [{ field: "id", direction: sortDirection }];
    } else {
      const invDirection: "asc" | "desc" = sortDirection === "desc" ? "asc" : "desc";
      sqlOrderBy = isComposite
        ? [{ field: sortField, direction: invDirection, nulls: nullsFor(invDirection) }, { field: "id", direction: invDirection }]
        : [{ field: "id", direction: invDirection }];
    }
  } else if (queryParams.sort && !isRelevanceSort) {
    // Offset pages honour an explicit sort too \u2014 previously the
    // first page of a cursor walk in "both" mode silently used the
    // default order, so page 2 (keyset) skipped/duplicated rows.
    // Same NULL placement + id tie-break as the cursor order.
    sqlOrderBy = isComposite
      ? [{ field: sortField, direction: sortDirection, nulls: sortDirection === "asc" ? "last" : "first" },
         { field: "id", direction: sortDirection }]
      : [{ field: "id", direction: sortDirection }];
  } else {
    sqlOrderBy = config.defaultSort ?? { field: "id", direction: "desc" };
  }

  const isFtsActive = !!(q && config.search && (searchStrategy === "fts5" || searchStrategy === "tsvector"));

  const withTree = resolveWith("list");

  const searchSubqueries = (forceLike = false) => buildSearchSubqueries({
    adapter, config, q: q ?? "", fields: searchFields,
    strategy: searchStrategy, dialect,
    tenantCondition: tenancy.tenantCondition, forceLike,
  });

  /**
   * Non-search predicates — tenancy, softDelete, scope, query filters —
   * shared by the unranked where, the ranked-id JOIN (applied before
   * LIMIT), hydration, and the relation-append query, so every phase
   * sees exactly the same row visibility.
   */
  const buildFilterConditions = (cols: any, ops: any) => {
    const { and, eq, gt, gte, lt, lte, isNull, isNotNull } = ops;
    const conditions: any[] = [];
    if (tenancy.tenantCondition) conditions.push(tenancy.tenantCondition);
    if (config.softDelete) conditions.push(trashedOnly ? isNotNull(cols[config.softDelete]) : isNull(cols[config.softDelete]));
    if (config.scope) {
      const scoped = config.scope(cols, ops, appContext);
      if (scoped) conditions.push(scoped);
    }
    const allowedFilters = config.filter?.allow || [];
    for (const [key, value] of Object.entries(queryParams)) {
      if (["limit", "page", "q", "sort", "order", "cursor", "after", "before", "direction", "trashed", "total"].includes(key)) continue;
      if (value === "" || value == null) continue;
      const rangeMatch = key.match(/^(.+)__(gte|lte|gt|lt|like)$/);
      let field: string = key;
      let op = eq;
      let isLike = false;
      if (rangeMatch) {
        const [, f, suffix] = rangeMatch;
        field = f!;
        if (suffix === "gte") op = gte;
        else if (suffix === "lte") op = lte;
        else if (suffix === "gt") op = gt;
        else if (suffix === "lt") op = lt;
        else if (suffix === "like") isLike = true;
      }
      if (deniedFields.has(field as string)) continue;
      if (allowedFilters.length > 0 && !allowedFilters.includes(field as string)) continue;
      if (cols[field]) {
        conditions.push(isLike
          ? buildLikeCondition(cols[field], String(value), adapter.getSql(), dialect)
          // Query-string values are strings; date/number/bigint/
          // boolean columns need their driver type or the mapper /
          // comparison breaks per dialect.
          : op(cols[field], coerceForColumn(cols[field], value)));
      }
    }
    return conditions.length > 0 ? and(...conditions) : undefined;
  };

  const buildBaseWhere = (forceLike = false, mode: "all" | "local" | "relation" = "all") => {
    const subs = searchSubqueries(forceLike);
    const subqueries = mode === "all" ? subs.all : subs[mode];
    return (cols: any, ops: any) => {
      const conditions: any[] = [];
      const filterCond = buildFilterConditions(cols, ops);
      if (filterCond) conditions.push(filterCond);
      if (subqueries.length > 0) {
        const sqlTag = adapter.getSql();
        conditions.push(ops.or(...subqueries.map((sq: any) => sqlTag`${cols.id} IN (${sq})`)));
      } else if (q && config.search) {
        conditions.push(ops.eq(cols.id, -1));
      }
      return conditions.length > 0 ? ops.and(...conditions) : undefined;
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
        // Keyset predicate over a NULLABLE sort column, matching the
        // declared NULL placement (ASC NULLS LAST / DESC NULLS
        // FIRST). Plain `col > ?` comparisons are never true for
        // NULL, so NULL-sort rows vanished between pages. The scan
        // direction (forward, or reversed for prev) decides the
        // formula; the cursor value is coerced to the column type
        // (a Date sort value round-trips through JSON as ISO text).
        const scanDesc = isForward ? isDesc : !isDesc;
        const col = cols[sortField];
        const value = coerceForColumn(col, cursorVal);
        const idAfter = scanDesc ? ops.lt(cols.id, cursorId) : ops.gt(cols.id, cursorId);
        if (cursorVal === null) {
          keysetCond = scanDesc
            // DESC NULLS FIRST: after the NULL group comes every
            // non-NULL row; within it, id descending.
            ? ops.or(ops.and(ops.isNull(col), idAfter), ops.isNotNull(col))
            // ASC NULLS LAST: only later NULL rows remain.
            : ops.and(ops.isNull(col), idAfter);
        } else if (scanDesc) {
          keysetCond = ops.or(
            ops.lt(col, value),
            ops.and(ops.eq(col, value), idAfter)
          );
        } else {
          keysetCond = ops.or(
            ops.gt(col, value),
            ops.and(ops.eq(col, value), idAfter),
            // NULLs sort last in ASC: they are all still ahead.
            ops.isNull(col)
          );
        }
      }
      return baseCond ? ops.and(baseCond, keysetCond) : keysetCond;
    };
  };

  const baseWhere = buildBaseWhere(false);
  const dataWhere = buildDataWhere(false);
  const queryKey = config.queryKey ?? config.name;
  // limit+1 proves hasNext whenever there is no total to compare
  // against (cursor pages always; offset pages in no-total mode).
  const fetchLimit = isCursorRequest || !includeTotal ? limit + 1 : limit;

  /**
   * Two-phase relevance search (P0.4): one JOIN for the page's ranked
   * ids (tenancy/scope/softDelete/filter applied before LIMIT), then
   * hydrate through the adapter and reorder in JS. Relation-only
   * matches append after the local ranked window, ordered by id ASC.
   * The total count query is the unchanged unranked count: meta.total
   * is the full match count (local + relation), NOT capped by
   * `maxCandidates` — with a cap, total can exceed the reachable
   * ranked window. In no-total mode neither count runs unless the
   * relation append needs the local count to place its offset, and
   * the window widens to limit+1 so hasNext is proved, not guessed.
   */
  const runRankedSearch = async (): Promise<[any[], number | undefined]> => {
    const cols = adapter.getColumns(config.table) as Record<string, any>;
    const ops = adapter.getOperators();
    const offsetVal = offset ?? 0;
    const window = includeTotal ? limit : limit + 1;
    const localLimit = maxCandidates !== undefined
      ? Math.max(0, Math.min(window, maxCandidates - offsetVal))
      : window;
    const relationSubs = searchSubqueries(false).relation;

    const rankedQuery = localLimit > 0 ? buildFts5RankedIdQuery({
      table: config.table,
      idColumn: cols.id,
      tableName: config.search.virtualTable.tableName,
      sanitizedQ,
      weights: config.search.virtualTable.weights,
      fields: (config.search.fields || []) as string[],
      allowedFields: searchFields,
      condition: buildFilterConditions(cols, ops),
      limit: localLimit,
      offset: offsetVal,
      sqlTag: adapter.getSql(),
    }) : null;

    const [rankedRows, totalCount] = await Promise.all([
      rankedQuery ? adapter.queryRaw(rankedQuery) : Promise.resolve([]),
      includeTotal ? adapter.count(config.table, baseWhere) : Promise.resolve(undefined),
    ]);

    const ids = (rankedRows as any[]).map((r: any) => r.id);
    let rows: any[] = [];
    if (ids.length > 0) {
      const hydrated = await adapter.findMany(config.table, {
        where: (c2: any, ops2: any) => {
          const filterCond = buildFilterConditions(c2, ops2);
          const inCond = ops2.inArray(c2.id, ids);
          return filterCond ? ops2.and(filterCond, inCond) : inCond;
        },
        with: withTree, queryKey,
      });
      const byId = new Map(hydrated.map((r: any) => [r.id, r]));
      rows = ids.map((id: any) => byId.get(id)).filter(Boolean);
    }

    if (relationSubs.length > 0 && ids.length < window) {
      // The local count is only needed here, to place the relation
      // offset past the local matches; a full local window skips it.
      const localCount = await adapter.count(config.table, buildBaseWhere(false, "local"));
      const effectiveLocal = maxCandidates !== undefined
        ? Math.min(localCount, maxCandidates)
        : localCount;
      const relationOffset = Math.max(0, offsetVal - effectiveLocal);
      const relationLimit = window - ids.length;
      const relationWhere = (c2: any, ops2: any) => {
        const base = buildBaseWhere(false, "relation")(c2, ops2);
        const localSubs = searchSubqueries(false).local;
        if (localSubs.length === 0) return base;
        const sqlTag = adapter.getSql();
        const notLocal = ops2.and(...localSubs.map((sq: any) => sqlTag`${c2.id} NOT IN (${sq})`));
        return base ? ops2.and(base, notLocal) : notLocal;
      };
      const relationRows = await adapter.findMany(config.table, {
        limit: relationLimit, offset: relationOffset,
        orderBy: { field: "id", direction: "asc" },
        where: relationWhere, with: withTree, queryKey,
      });
      rows = [...rows, ...relationRows];
    }
    return [rows, totalCount];
  };

  let rawRows: any[];
  let total: number | undefined;
  try {
    if (rankedSearch) {
      [rawRows, total] = await runRankedSearch();
    } else {
      [rawRows, total] = await Promise.all([
        adapter.findMany(config.table, { limit: fetchLimit, offset, orderBy: sqlOrderBy, where: cursorObj ? dataWhere : baseWhere, with: withTree, queryKey }),
        includeTotal ? adapter.count(config.table, baseWhere) : Promise.resolve(undefined)
      ]);
    }
  } catch (err: any) {
    // Config errors are never masked by the LIKE fallback: a wrong
    // strategy/dialect pairing must surface, not degrade silently.
    if (err instanceof ApiError || err?.code === "INVALID_SEARCH_CONFIG") throw err;
    if (isFtsActive) {
      console.warn(`[HonoCube Search] Full-text search failed (${err.message}), falling back to LIKE search.`);
      const fallbackBaseWhere = buildBaseWhere(true);
      const fallbackDataWhere = buildDataWhere(true);
      const fallbackOrderBy = config.defaultSort ?? { field: "id", direction: "desc" };
      [rawRows, total] = await Promise.all([
        adapter.findMany(config.table, { limit: fetchLimit, offset, orderBy: fallbackOrderBy, where: cursorObj ? fallbackDataWhere : fallbackBaseWhere, with: withTree, queryKey }),
        includeTotal ? adapter.count(config.table, fallbackBaseWhere) : Promise.resolve(undefined)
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
    if (pageRows.length === 0) {
      // Empty page: claim only what the limit+1 fetch proved — neither
      // direction. A cursor's existence does not prove rows still
      // exist on the other side of it.
      hasNext = false;
      hasPrev = false;
    } else if (direction === "next") {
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
    if (includeTotal) {
      hasNext = (curPage * limit) < (total as number);
    } else {
      hasNext = rawRows.length > limit;
      pageRows = hasNext ? rawRows.slice(0, limit) : rawRows;
    }
  }

  let resultRows = pageRows;
  if (config.hooks?.afterFetch) {
    resultRows = await config.hooks.afterFetch(pageRows as any[], c, appContext);
  }

  const encodeCursor = (record: any) => {
    const payload: Record<string, any> = { id: record.id };
    // Preserve NULL sort values: omitting them made the next page
    // reject its own cursor (or skip the NULL group entirely).
    if (isComposite) payload[sortField] = record[sortField] ?? null;
    return toBase64Url(JSON.stringify(payload));
  };

  const nextCursor = (hasNext && resultRows.length > 0) ? encodeCursor(resultRows[resultRows.length - 1]) : null;
  const prevCursor = (hasPrev && resultRows.length > 0) ? encodeCursor(resultRows[0]) : null;
  // An explicit sort on an offset first page also emits cursors, so a
  // client can start a keyset walk from page 1 in "both" mode
  // instead of the walk silently ending after one page.
  const includeCursorMeta = Boolean(rawCursor) || Boolean(queryParams.direction) ||
    paginationType === "cursor" || Boolean(queryParams.sort);
  const includeOffsetMeta = page !== undefined && paginationType !== "cursor" && !rawCursor;
  const meta: Record<string, any> = {
    // total/totalPages only when a count actually ran.
    ...(includeTotal
      ? { total, ...(includeOffsetMeta ? { totalPages: limit > 0 ? Math.ceil((total as number) / limit) : 0 } : {}) }
      : {}),
    ...(includeOffsetMeta ? { page, limit } : { limit }),
    ...(includeCursorMeta || (includeOffsetMeta && !includeTotal)
      ? { ...(includeCursorMeta ? { nextCursor, prevCursor } : {}), hasNext, hasPrev }
      : {})
  };

  const projected = await finalize(resultRows, appContext, config, c, "list", tenancy, { deniedFields });
  if (attachAllowedActions && Array.isArray(projected)) {
    // Server-computed workflow actions per row, same evaluation as
    // detail — list UIs render transition controls from server truth
    // instead of duplicating the machine (or guessing from state).
    await Promise.all(
      projected.map(async (row: any, index: number) => {
        if (row && typeof row === "object") {
          row.allowedActions = await allowedWorkflowActions(
            globalConfig, config, resultRows[index], appContext
          );
        }
      })
    );
  }
  const response = {
    success: true,
    // One projection batch for the page: record-independent FLAC and
    // config hoists are shared, reusing the denied set computed above.
    data: projected,
    meta
  };

  if (cacheKey) {
    await globalConfig!.cache!.set(cacheKey, response, config.cache?.ttl);
  }

  return c.json(response);
}
