import { ResourceSearchConfig, ResourceVirtualTableConfig, ResourceTsvectorConfig } from "../../types.js";
import { DatabaseAdapter } from "../base.js";
import { ApiError } from "../../utils/errors.js";

/**
 * A search configuration that cannot run on the configured dialect.
 * Always loud (500, never a silent LIKE degrade): a strategy typo or a
 * dialect mismatch must surface at startup/first use, and the list
 * FTS-fallback must never mask it as a transient FTS failure.
 */
export function invalidSearchConfig(message: string): ApiError {
  return new ApiError(500, "INVALID_SEARCH_CONFIG", message);
}

const SEARCH_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Validates an identifier that will be spliced into search SQL (FTS5
 * virtual-table name, FTS column names). These come from developer
 * config, never request input, but a typo'd or crafted name must fail
 * loudly as INVALID_SEARCH_CONFIG instead of reaching raw SQL.
 */
export function assertSearchIdentifier(name: string, kind: string): string {
  if (typeof name !== "string" || !SEARCH_IDENTIFIER.test(name)) {
    throw invalidSearchConfig(
      `Invalid search ${kind} "${String(name)}": expected a plain SQL identifier.`
    );
  }
  return name;
}

/**
 * Sanitizes a raw user search string into a valid SQLite / D1 FTS5 query.
 *
 * - Trims whitespace and extracts double-quoted phrases (e.g., "web framework").
 * - Escapes inner quotes inside phrases.
 * - Strips characters that cause FTS5 syntax errors: punctuation, unmatched parentheses, colons, leading asterisks.
 * - Quotes bare operators ("AND", "OR", "NOT", "NEAR") so they are treated as literal terms rather than invalid operators.
 * - Adds a suffix asterisk `*` for prefix matching on individual terms.
 */
export function sanitizeFts5Query(query: string): string {
  if (!query || typeof query !== "string") return "";
  const trimmed = query.trim();
  if (!trimmed) return "";

  const tokens: string[] = [];
  const regex = /"([^"]*)"|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(trimmed)) !== null) {
    if (match[1] !== undefined) {
      // Quoted phrase: preserve literal search phrase
      const phrase = match[1].replace(/"/g, '""').trim();
      if (phrase) {
        tokens.push(`"${phrase}"`);
      }
    } else if (match[2] !== undefined) {
      // Unquoted term: clean up punctuation and handle operators / prefixes
      let term = match[2];
      term = term.replace(/[^\p{L}\p{N}_-]/gu, "");
      if (!term) continue;

      // A hyphen inside a bareword is FTS5 column-filter syntax
      // (`well-known*` parses as column `well`, `-x*` is a syntax
      // error), so hyphenated terms split into their parts.
      for (const part of term.split("-")) {
        if (!part) continue;
        const upper = part.toUpperCase();
        if (upper === "AND" || upper === "OR" || upper === "NOT" || upper === "NEAR") {
          tokens.push(`"${part}"`);
        } else {
          tokens.push(`${part}*`);
        }
      }
    }
  }

  return tokens.join(" ");
}

/**
 * Resolves the effective full-text search strategy based on configuration and database dialect.
 *
 * Explicit strategies are validated against the dialect and refuse
 * loudly on mismatch \u2014 `fts5` is SQLite/D1 only, `tsvector`
 * PostgreSQL only, `fulltext` MySQL only. Silently degrading any of
 * them to LIKE hid misconfiguration behind wrong (substring, unranked,
 * index-less) results. `auto` picks the dialect's full-text engine
 * only when its backing structure is declared (FTS5 virtual table,
 * tsvector config, MySQL `fulltext` config), otherwise LIKE.
 */
export function resolveSearchStrategy(
  config?: ResourceSearchConfig,
  dialect: "postgresql" | "mysql" | "sqlite" = "sqlite"
): "fts5" | "tsvector" | "fulltext" | "like" {
  if (!config) return "like";

  const requested = config.strategy ?? "auto";
  if (requested !== "auto") {
    const requiredDialect = { fts5: "sqlite", tsvector: "postgresql", fulltext: "mysql" } as const;
    if (requested === "like") return "like";
    const required = (requiredDialect as any)[requested];
    if (!required) {
      throw invalidSearchConfig(
        `Unknown search strategy "${requested}". Expected "auto", "fts5", "tsvector", "fulltext" or "like".`
      );
    }
    if (required !== dialect) {
      throw invalidSearchConfig(
        `Search strategy "${requested}" requires the ${required} dialect, but this resource runs on ${dialect}. ` +
        `Fix search.strategy for this dialect; refusing to silently degrade to LIKE search.`
      );
    }
    if (requested === "fts5" && config.virtualTable?.tableName) {
      assertSearchIdentifier(config.virtualTable.tableName, "virtual table name");
      for (const field of config.fields ?? []) {
        assertSearchIdentifier(String(field), "field name");
      }
    }
    if (requested === "fts5" && !config.virtualTable?.tableName) {
      throw invalidSearchConfig(
        `Search strategy "fts5" requires search.virtualTable.tableName (the FTS5 virtual table). ` +
        `Refusing to silently degrade to LIKE search.`
      );
    }
    return requested;
  }

  // Auto-detect based on dialect and declared backing structure.
  if (dialect === "sqlite" && config.virtualTable?.tableName) {
    assertSearchIdentifier(config.virtualTable.tableName, "virtual table name");
    return "fts5";
  }
  if (dialect === "postgresql" && config.tsvector) {
    return "tsvector";
  }
  if (dialect === "mysql" && config.fulltext) {
    return "fulltext";
  }

  return "like";
}

/**
 * Escapes a user term for use inside a LIKE pattern so `%`, `_` and `\`
 * match literally instead of acting as wildcards. Pair with an explicit
 * `ESCAPE '\'` clause (see {@link buildLikeCondition}): SQLite has no
 * default LIKE escape character, so escaping without the clause would
 * still treat `%`/`_` as wildcards there.
 */
export function escapeLikePattern(term: string): string {
  return String(term).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Builds `<column> LIKE '%<term>%' ESCAPE '\'` with the term escaped
 * literally. MySQL needs the escape character written `'\\'` in SQL text
 * (a lone `'\'` would escape the closing quote under MySQL's default
 * string parsing); SQLite/PostgreSQL take `'\'`. The pattern itself is a
 * bound parameter in every dialect, so its backslashes are not subject to
 * string-literal parsing.
 */
export function buildLikeCondition(
  column: any,
  term: string,
  sqlTag: any,
  dialect: "postgresql" | "mysql" | "sqlite" = "sqlite",
  mode: "contains" | "prefix" = "contains"
): any {
  const escaped = escapeLikePattern(term);
  const pattern = mode === "prefix" ? `${escaped}%` : `%${escaped}%`;
  const escapeClause = dialect === "mysql" ? "ESCAPE '\\\\'" : "ESCAPE '\\'";
  // PostgreSQL LIKE is case-SENSITIVE (SQLite/MySQL default collations
  // are not), so the same search silently missed rows there. ILIKE is
  // the case-insensitive form every other dialect already behaves as.
  const operator = dialect === "postgresql" ? "ILIKE" : "LIKE";
  return sqlTag`${column} ${sqlTag.raw(operator)} ${pattern} ${sqlTag.raw(escapeClause)}`;
}

/**
 * Restricts an FTS5 MATCH query to the columns the caller may search
 * (H16). When some configured fields are denied for this caller, the
 * query becomes `{allowed cols} : (<sanitized>)` so a term that only
 * appears in a denied/hidden column cannot match — including rows a
 * pre-existing index or external triggers already populated with denied
 * values. Returns "" when no field is searchable.
 */
export function buildFts5MatchQuery(
  sanitizedQ: string,
  fields: string[],
  allowedFields: string[] = fields
): string {
  if (!sanitizedQ) return "";
  // No configured field list: nothing to restrict against (externally
  // trigger-synced tables configured without fields keep working).
  if (fields.length === 0) return sanitizedQ;
  // Configured fields are developer config: invalid names are loud.
  // The allowed subset may derive from caller field policy, so
  // non-identifier entries there are filtered, never spliced (H16).
  for (const field of fields) assertSearchIdentifier(field, "field name");
  const allowed = allowedFields.filter((f) => SEARCH_IDENTIFIER.test(f));
  if (allowed.length === 0) return "";
  const coversAll = fields.every((f) => allowed.includes(f));
  if (coversAll) return sanitizedQ;
  const cols = allowed.map((f) => `"${f}"`).join(" ");
  return `{${cols}} : (${sanitizedQ})`;
}

/**
 * BM25 expression with weights positional over the full configured field
 * list (the virtual table's column order). Denied fields get weight 0 so
 * they cannot influence ranking even if an old index contains them.
 */
function buildBm25Sql(
  tableName: string,
  weights: Record<string, number> | undefined,
  fields: string[],
  allowedFields: string[],
  sqlTag: any
): any {
  assertSearchIdentifier(tableName, "virtual table name");
  if (fields.length === 0 || !weights) {
    return sqlTag`bm25(${sqlTag.raw(tableName)})`;
  }
  const weightsList = fields.map((f) =>
    allowedFields.includes(f) ? (weights[f] ?? 1.0) : 0
  );
  return sqlTag`bm25(${sqlTag.raw(tableName)}, ${sqlTag.raw(weightsList.join(", "))})`;
}

/**
 * Builds the BM25 order expression for SQLite / Cloudflare D1 FTS5 virtual tables.
 *
 * @deprecated Correlated per-row subquery: SQLite re-runs the MATCH for
 * every row of the outer query, which measured ~20s at 10k rows for a
 * common term. The kernel no longer uses this; list ranking goes through
 * {@link buildFts5RankedIdQuery} (one JOIN). Kept exported for
 * compatibility only.
 *
 * In SQLite FTS5, bm25() returns lower (more negative) values for better relevance,
 * so ascending order (`asc`) sorts the highest relevance matches to the top.
 */
export function buildFts5OrderExpression(
  tableName: string,
  weights: Record<string, number> | undefined,
  fields: string[],
  sanitizedQ: string,
  colId: any,
  sqlTag: any
): any {
  assertSearchIdentifier(tableName, "virtual table name");
  if (!sanitizedQ) return undefined;

  const weightsList = fields.length > 0 && weights
    ? fields.map(f => (weights[f] != null ? weights[f] : 1.0))
    : [];

  const bm25Sql = weightsList.length > 0
    ? sqlTag`bm25(${sqlTag.raw(tableName)}, ${sqlTag.raw(weightsList.join(", "))})`
    : sqlTag`bm25(${sqlTag.raw(tableName)})`;

  return sqlTag`(SELECT ${bm25Sql} FROM ${sqlTag.raw(tableName)} WHERE ${sqlTag.raw(tableName)} MATCH ${sanitizedQ} AND rowid = ${colId})`;
}

/**
 * Builds an FTS5 subquery resolving rowids of matching records:
 * `SELECT rowid FROM <tableName> WHERE <tableName> MATCH <query>`
 *
 * No `ORDER BY bm25(...)` here: inside an `IN (...)` subquery the order
 * is discarded by the outer query, so ranking there only burned CPU.
 * Relevance ordering is the ranked-id phase ({@link buildFts5RankedIdQuery}).
 * `fields` is the full configured field list (virtual-table column
 * order, for bm25 weights); `allowedFields` is the subset this caller
 * may search and restricts the MATCH via a column filter.
 */
export function buildFts5Subquery(
  tableName: string,
  sanitizedQ: string,
  weights: Record<string, number> | undefined,
  fields: string[],
  sqlTag: any,
  allowedFields: string[] = fields
): any {
  assertSearchIdentifier(tableName, "virtual table name");
  const matchQuery = buildFts5MatchQuery(sanitizedQ, fields, allowedFields);
  if (!matchQuery) return sqlTag`SELECT NULL WHERE 1 = 0`;
  return sqlTag`SELECT rowid FROM ${sqlTag.raw(tableName)} WHERE ${sqlTag.raw(tableName)} MATCH ${matchQuery}`;
}

/**
 * Phase 1 of relevance-ranked list search (P0.4): one JOIN returning the
 * page's ids with their bm25 rank, best first, `id ASC` tie-break.
 * `condition` carries the same tenancy/scope/softDelete/filter
 * predicates the unranked list applies, so they bite before LIMIT —
 * a filtered-out top match cannot leave a short page. Phase 2 hydrates
 * these ids through the adapter and reorders in JS.
 */
export function buildFts5RankedIdQuery(params: {
  table: any;
  idColumn: any;
  tableName: string;
  sanitizedQ: string;
  weights: Record<string, number> | undefined;
  fields: string[];
  allowedFields?: string[];
  condition?: any;
  limit: number;
  offset: number;
  sqlTag: any;
}): any {
  const { table, idColumn, tableName, sanitizedQ, weights, fields, condition, limit, offset, sqlTag } = params;
  const allowedFields = params.allowedFields ?? fields;
  assertSearchIdentifier(tableName, "virtual table name");
  const matchQuery = buildFts5MatchQuery(sanitizedQ, fields, allowedFields);
  const bm25Sql = buildBm25Sql(tableName, weights, fields, allowedFields, sqlTag);
  const conditionSql = condition ? sqlTag`AND (${condition})` : sqlTag``;
  return sqlTag`SELECT ${idColumn} AS id, ${bm25Sql} AS __rank FROM ${table} JOIN ${sqlTag.raw(tableName)} ON ${sqlTag.raw(tableName)}.rowid = ${idColumn} WHERE ${sqlTag.raw(tableName)} MATCH ${matchQuery} ${conditionSql} ORDER BY __rank ASC, ${idColumn} ASC LIMIT ${limit} OFFSET ${offset}`;
}

/**
 * Builds a PostgreSQL tsvector condition or subquery.
 */
export function buildTsvectorCondition(
  tsvectorConfig: ResourceTsvectorConfig | undefined,
  fields: string[],
  q: string,
  cols: Record<string, any>,
  sqlTag: any
): any {
  const lang = tsvectorConfig?.language || "english";
  // A configured column absent from the table falls back to the
  // dynamic expression below (documented behaviour); configured
  // fields, by contrast, must exist.
  for (const field of fields) {
    if (!cols[field]) {
      throw invalidSearchConfig(
        `Search field "${field}" is not a column on this resource's table.`
      );
    }
  }

  if (tsvectorConfig?.column && cols[tsvectorConfig.column]) {
    return sqlTag`${cols[tsvectorConfig.column]} @@ websearch_to_tsquery(${lang}, ${q})`;
  }

  // Dynamic tsvector expression from fields
  const concatCols = sqlTag.join(
    fields.map(f => sqlTag`coalesce(${cols[f]}, '')`),
    sqlTag` || ' ' || `
  );
  return sqlTag`to_tsvector(${lang}, ${concatCols}) @@ websearch_to_tsquery(${lang}, ${q})`;
}

/**
 * Sanitizes a raw user search string into a MySQL boolean-mode
 * full-text query: every term required (`+term`) with prefix matching
 * (`term*`), operators/punctuation stripped so user input cannot
 * inject boolean syntax. Returns "" when no term survives.
 */
export function sanitizeFulltextQuery(query: string): string {
  if (!query || typeof query !== "string") return "";
  const terms = query
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}_]/gu, ""))
    .filter(Boolean);
  return terms.map((term) => `+${term}*`).join(" ");
}

/**
 * Builds `MATCH (cols...) AGAINST (? IN BOOLEAN MODE)` for MySQL.
 * The column list must match a FULLTEXT index exactly or MySQL
 * refuses the query \u2014 that error is deliberately loud (a missing
 * index is a deployment bug, not a reason to degrade to LIKE).
 * Returns null when the query has no searchable term.
 */
export function buildFulltextCondition(
  fields: string[],
  q: string,
  cols: Record<string, any>,
  sqlTag: any
): any {
  for (const field of fields) {
    if (!cols[field]) {
      throw invalidSearchConfig(
        `Search field "${field}" is not a column on this resource's table.`
      );
    }
  }
  const sanitized = sanitizeFulltextQuery(q);
  if (!sanitized || fields.length === 0) return null;
  const colList = sqlTag.join(fields.map((f) => sqlTag`${cols[f]}`), sqlTag`, `);
  return sqlTag`MATCH (${colList}) AGAINST (${sanitized} IN BOOLEAN MODE)`;
}

/**
 * Search fields that may be written into a search index (H16): the
 * configured fields minus `hidden` fields and fields whose FLAC read
 * rule is not literally `true`. The index is a system audience with no
 * roles — a role-restricted value must not be indexed even though some
 * callers could read it, because MATCH existence/ranking would leak it
 * to everyone else. Such fields remain searchable only where the query
 * itself can apply the caller's field policy (LIKE / dynamic tsvector
 * over the main table).
 */
export function indexableSearchFields(config: any): string[] {
  const fields = ((config?.search?.fields || []) as string[]);
  const hidden = new Set<string>([
    ...((config?.hidden as string[] | undefined) ?? []),
    ...((config?.writeOnly as string[] | undefined) ?? []),
  ]);
  return fields.filter((f) => {
    if (hidden.has(f)) return false;
    const rule = config?.fields?.[f];
    return !(rule?.read !== undefined && rule.read !== true);
  });
}

/**
 * Builds the search id-subqueries shared by list and aggregate, split
 * into local (main table) and relation matches so list ranking can
 * append relation-only matches after local ranked matches. `fields`
 * must already be filtered to what the caller may read; relation search
 * fields are additionally filtered by each relation's `hidden` list.
 * All LIKE terms are escaped literally.
 */
export function buildSearchSubqueries(params: {
  adapter: any;
  config: any;
  q: string;
  fields: string[];
  strategy: "fts5" | "tsvector" | "fulltext" | "like";
  dialect: "postgresql" | "mysql" | "sqlite";
  tenantCondition?: any;
  forceLike?: boolean;
}): { local: any[]; relation: any[]; all: any[] } {
  const { adapter, config, q, fields, dialect, tenantCondition } = params;
  const local: any[] = [];
  const relation: any[] = [];
  if (!q || !config.search) return { local, relation, all: [] };

  const strategy = params.forceLike ? "like" : params.strategy;
  const ops = adapter.getOperators();
  const sqlTag = adapter.getSql();
  const cols = adapter.getColumns(config.table) as Record<string, any>;
  const allFields = ((config.search.fields || []) as string[]);

  if (strategy === "fts5") {
    if (!config.search.virtualTable?.tableName) {
      throw invalidSearchConfig(
        `Resource '${config.name}': search strategy "fts5" requires search.virtualTable.tableName. ` +
        `Refusing to silently degrade to LIKE search.`
      );
    }
    const sanitizedQ = sanitizeFts5Query(q);
    if (sanitizedQ) {
      local.push(buildFts5Subquery(
        config.search.virtualTable.tableName, sanitizedQ,
        config.search.virtualTable.weights, allFields, sqlTag, fields
      ));
    }
  } else if (strategy === "fulltext") {
    if (fields.length === 0) {
      throw invalidSearchConfig(
        `Resource '${config.name}': search strategy "fulltext" requires searchable fields ` +
        `matching a MySQL FULLTEXT index. Refusing to silently degrade to LIKE search.`
      );
    }
    const matchCondition = buildFulltextCondition(fields, q, cols, sqlTag);
    if (matchCondition) {
      const searchConds = [matchCondition];
      if (tenantCondition) searchConds.push(tenantCondition);
      local.push(adapter.getDb()
        .select({ id: adapter.getColumn(config.table as any, "id") })
        .from(config.table).where(ops.and(...searchConds)));
    }
  } else if (strategy === "tsvector") {
    if (fields.length === 0 && !config.search.tsvector?.column) {
      throw invalidSearchConfig(
        `Resource '${config.name}': search strategy "tsvector" requires searchable fields ` +
        `or search.tsvector.column. Refusing to silently degrade to LIKE search.`
      );
    }
    if (fields.length > 0 || allFields.length === 0) {
      // A precomputed tsvector column may embed denied fields; when the
      // caller may not read every configured field, build the vector
      // dynamically from the allowed fields instead.
      const tsvectorConfig = fields.length < allFields.length
        ? { ...config.search.tsvector, column: undefined }
        : config.search.tsvector;
      const tsCondition = buildTsvectorCondition(tsvectorConfig, fields, q, cols, sqlTag);
      const searchConds = [tsCondition];
      if (tenantCondition) searchConds.push(tenantCondition);
      local.push(adapter.getDb()
        .select({ id: adapter.getColumn(config.table as any, "id") })
        .from(config.table).where(ops.and(...searchConds)));
    }
  } else if (fields.length > 0) {
    const searchConds = [ops.or(...fields.map((f: string) =>
      buildLikeCondition(adapter.getColumn(config.table as any, f), q, sqlTag, dialect)))];
    if (tenantCondition) searchConds.push(tenantCondition);
    local.push(adapter.getDb()
      .select({ id: adapter.getColumn(config.table as any, "id") })
      .from(config.table).where(ops.and(...searchConds)));
  }

  if (config.search.relations) {
    const searchable = (rel: any): string[] =>
      ((rel.search || []) as string[]).filter((f) => !(rel.hidden || []).includes(f));
    for (const relName of config.search.relations) {
      const oneRel = config.relations?.one?.find((r: any) => r.name === relName);
      if (oneRel && searchable(oneRel).length > 0) {
        relation.push(adapter.getDb()
          .select({ parentId: adapter.getColumn(config.table as any, oneRel.foreignKey) })
          .from(config.table)
          .innerJoin(oneRel.table, ops.eq(adapter.getColumn(oneRel.table, oneRel.referenceKey), adapter.getColumn(config.table as any, oneRel.foreignKey)))
          .where(ops.or(...searchable(oneRel).map((f: string) =>
            buildLikeCondition(adapter.getColumn(oneRel.table, f), q, sqlTag, dialect)))));
      }

      const manyRel = config.relations?.many?.find((r: any) => r.name === relName);
      if (manyRel && searchable(manyRel).length > 0) {
        relation.push(adapter.getDb()
          .select({ parentId: adapter.getColumn(manyRel.table, manyRel.foreignKey) })
          .from(manyRel.table)
          .where(ops.or(...searchable(manyRel).map((f: string) =>
            buildLikeCondition(adapter.getColumn(manyRel.table, f), q, sqlTag, dialect)))));
      }

      const pivotRel = config.relations?.pivots?.find((r: any) => r.name === relName);
      if (pivotRel && searchable(pivotRel).length > 0 && pivotRel.targetTable) {
        relation.push(adapter.getDb()
          .select({ parentId: adapter.getColumn(pivotRel.table, pivotRel.foreignKey) })
          .from(pivotRel.table)
          .innerJoin(pivotRel.targetTable, ops.eq(adapter.getColumn(pivotRel.targetTable, pivotRel.targetReferenceKey), adapter.getColumn(pivotRel.table, pivotRel.referenceKey)))
          .where(ops.or(...searchable(pivotRel).map((f: string) =>
            buildLikeCondition(adapter.getColumn(pivotRel.targetTable, f), q, sqlTag, dialect)))));
      }
    }
  }

  return { local, relation, all: [...local, ...relation] };
}

/**
 * Synchronizes a record into an FTS5 virtual table when `sync: "hooks"` is enabled.
 * `fields` must be the indexable subset (see {@link indexableSearchFields});
 * when it is empty the row is still removed on update/delete so a stale
 * entry cannot outlive the record.
 */
export async function syncVirtualTableRecord(
  action: "create" | "update" | "delete",
  record: any,
  virtualTableConfig: ResourceVirtualTableConfig | undefined,
  fields: string[],
  tx: DatabaseAdapter<any, any, any>
): Promise<void> {
  if (!virtualTableConfig || virtualTableConfig.sync !== "hooks") {
    return;
  }
  const tableName = virtualTableConfig.tableName;
  if (!tableName) return;
  // Config identifiers spliced into raw SQL: validate loudly (a bad
  // name is a deployment bug, not a transient sync failure to warn on).
  assertSearchIdentifier(tableName, "virtual table name");
  for (const field of fields) assertSearchIdentifier(field, "field name");

  const id = record?.id;
  if (id == null) return;

  const sqlTag = tx.getSql();
  const executeQuery = async (query: any) => {
    if (typeof tx.execute === "function") {
      return await tx.execute(query);
    }
    const db = tx.getDb();
    if (typeof db.run === "function") {
      return await db.run(query);
    }
    if (typeof db.execute === "function") {
      return await db.execute(query);
    }
    throw new Error("Underlying database does not support run or execute");
  };

  try {
    if (action === "create") {
      if (fields.length === 0) return;
      const colSql = sqlTag.join(fields.map(f => sqlTag.raw(`"${f}"`)), sqlTag`, `);
      const valSql = sqlTag.join(fields.map(f => sqlTag`${record[f] ?? ""}`), sqlTag`, `);
      await executeQuery(sqlTag`INSERT INTO ${sqlTag.raw(tableName)} (rowid, ${colSql}) VALUES (${id}, ${valSql})`);
    } else if (action === "update") {
      try {
        await executeQuery(sqlTag`DELETE FROM ${sqlTag.raw(tableName)} WHERE rowid = ${id}`);
      } catch {
        try {
          const colSql = sqlTag.join(fields.map(f => sqlTag.raw(`"${f}"`)), sqlTag`, `);
          const valSql = sqlTag.join(fields.map(f => sqlTag`${record[f] ?? ""}`), sqlTag`, `);
          await executeQuery(sqlTag`INSERT INTO ${sqlTag.raw(tableName)} (${sqlTag.raw(tableName)}, rowid, ${colSql}) VALUES ('delete', ${id}, ${valSql})`);
        } catch {
          // ignore
        }
      }

      if (fields.length === 0) return;
      const colSql = sqlTag.join(fields.map(f => sqlTag.raw(`"${f}"`)), sqlTag`, `);
      const valSql = sqlTag.join(fields.map(f => sqlTag`${record[f] ?? ""}`), sqlTag`, `);
      await executeQuery(sqlTag`INSERT INTO ${sqlTag.raw(tableName)} (rowid, ${colSql}) VALUES (${id}, ${valSql})`);
    } else if (action === "delete") {
      try {
        await executeQuery(sqlTag`DELETE FROM ${sqlTag.raw(tableName)} WHERE rowid = ${id}`);
      } catch {
        try {
          const colSql = sqlTag.join(fields.map(f => sqlTag.raw(`"${f}"`)), sqlTag`, `);
          const valSql = sqlTag.join(fields.map(f => sqlTag`${record[f] ?? ""}`), sqlTag`, `);
          await executeQuery(sqlTag`INSERT INTO ${sqlTag.raw(tableName)} (${sqlTag.raw(tableName)}, rowid, ${colSql}) VALUES ('delete', ${id}, ${valSql})`);
        } catch {
          // ignore
        }
      }
    }
  } catch (err: any) {
    console.warn(`[HonoCube Search] Virtual table sync failed: ${err.message}`);
  }
}
