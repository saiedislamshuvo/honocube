import { describe, it, expect, vi } from "vitest";
import { sql, getTableColumns, eq, and, or } from "drizzle-orm";
import { sqliteTable, integer, text, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { pgTable, text as pgText, PgDialect } from "drizzle-orm/pg-core";
import { mysqlTable, varchar, MySqlDialect } from "drizzle-orm/mysql-core";
import {
  sanitizeFts5Query, resolveSearchStrategy, escapeLikePattern,
  buildLikeCondition, buildFts5MatchQuery, buildFts5OrderExpression,
  buildFts5Subquery, buildFts5RankedIdQuery, buildTsvectorCondition,
  sanitizeFulltextQuery, buildFulltextCondition, indexableSearchFields,
  buildSearchSubqueries, syncVirtualTableRecord, invalidSearchConfig,
} from "../../src/data/search/engine.js";

/**
 * Risk-target coverage: search-engine branches. The security-relevant
 * outcomes: user input can never inject FTS5/MySQL boolean syntax,
 * denied fields cannot match or rank (H16), a strategy/dialect
 * mismatch is loud instead of a silent LIKE degrade, and virtual
 * table sync failure never fails the write it rides on.
 */
const sq = (e: any) => new SQLiteSyncDialect().sqlToQuery(e);
const pg = (e: any) => new PgDialect().sqlToQuery(e);
const my = (e: any) => new MySqlDialect().sqlToQuery(e);

const items = sqliteTable("items", {
  id: integer("id").primaryKey(), title: text("title"), body: text("body"),
  authorId: integer("author_id"), tenantId: text("tenant_id"),
});
const authors = sqliteTable("authors", {
  id: integer("id").primaryKey(), name: text("name"), secret: text("secret"),
});
const comments = sqliteTable("comments", {
  id: integer("id").primaryKey(), itemId: integer("item_id"), body: text("body"),
});
const tags = sqliteTable("tags", { id: integer("id").primaryKey(), label: text("label") });
const itemTags = sqliteTable("item_tags", {
  id: integer("id").primaryKey(), itemId: integer("item_id"), tagId: integer("tag_id"),
});

describe("sanitizeFts5Query", () => {
  it("prefix-matches terms and strips FTS5 syntax characters", () => {
    expect(sanitizeFts5Query("hello world")).toBe("hello* world*");
    expect(sanitizeFts5Query("hello*")).toBe("hello*");
    expect(sanitizeFts5Query("(hello) title:world -x")).toBe("hello* titleworld* x*");
    expect(sanitizeFts5Query("a_b-c.d")).toBe("a_b* cd*");
    expect(sanitizeFts5Query("well-known")).toBe("well* known*");
  });

  it("quotes bare operators so they are literal terms", () => {
    expect(sanitizeFts5Query("fish AND chips OR NOT NEAR")).toBe('fish* "AND" chips* "OR" "NOT" "NEAR"');
    expect(sanitizeFts5Query("and")).toBe('"and"');
  });

  it("preserves quoted phrases, drops empty ones", () => {
    expect(sanitizeFts5Query('"web framework" hono')).toBe('"web framework" hono*');
    expect(sanitizeFts5Query('"" hono')).toBe("hono*");
    expect(sanitizeFts5Query('"  "')).toBe("");
  });

  it("empty / non-string / punctuation-only input yields no query", () => {
    expect(sanitizeFts5Query("")).toBe("");
    expect(sanitizeFts5Query("   ")).toBe("");
    expect(sanitizeFts5Query(undefined as any)).toBe("");
    expect(sanitizeFts5Query(42 as any)).toBe("");
    expect(sanitizeFts5Query("!!! *** ---")).toBe("");
  });
});

describe("resolveSearchStrategy", () => {
  it("no config or explicit like is LIKE on every dialect", () => {
    for (const d of ["sqlite", "postgresql", "mysql"] as const) {
      expect(resolveSearchStrategy(undefined, d)).toBe("like");
      expect(resolveSearchStrategy({ fields: ["title"], strategy: "like" } as any, d)).toBe("like");
    }
    expect(resolveSearchStrategy(undefined)).toBe("like");
  });

  it("explicit strategy must match the dialect or refuse loudly", () => {
    expect(resolveSearchStrategy({ strategy: "tsvector" } as any, "postgresql")).toBe("tsvector");
    expect(resolveSearchStrategy({ strategy: "fulltext" } as any, "mysql")).toBe("fulltext");
    expect(resolveSearchStrategy(
      { strategy: "fts5", virtualTable: { tableName: "items_fts" } } as any, "sqlite")).toBe("fts5");
    for (const [strategy, dialect] of [
      ["fts5", "postgresql"], ["fts5", "mysql"],
      ["tsvector", "sqlite"], ["tsvector", "mysql"],
      ["fulltext", "sqlite"], ["fulltext", "postgresql"],
    ] as const) {
      expect(() => resolveSearchStrategy(
        { strategy, virtualTable: { tableName: "x" } } as any, dialect))
        .toThrow(/refusing to silently degrade/i);
    }
  });

  it("fts5 without a virtual table and unknown strategies are loud config errors", () => {
    expect(() => resolveSearchStrategy({ strategy: "fts5" } as any, "sqlite"))
      .toThrow(/virtualTable\.tableName/);
    expect(() => resolveSearchStrategy({ strategy: "elastic" } as any, "sqlite"))
      .toThrow(/Unknown search strategy "elastic"/);
    try {
      resolveSearchStrategy({ strategy: "elastic" } as any, "sqlite");
      expect.unreachable();
    } catch (err: any) {
      expect(err.status).toBe(500);
      expect(err.code).toBe("INVALID_SEARCH_CONFIG");
    }
  });

  it("auto picks the dialect engine only when its backing structure is declared", () => {
    expect(resolveSearchStrategy({ virtualTable: { tableName: "x" } } as any, "sqlite")).toBe("fts5");
    expect(resolveSearchStrategy({} as any, "sqlite")).toBe("like");
    expect(resolveSearchStrategy({ tsvector: {} } as any, "postgresql")).toBe("tsvector");
    expect(resolveSearchStrategy({} as any, "postgresql")).toBe("like");
    expect(resolveSearchStrategy({ fulltext: true } as any, "mysql")).toBe("fulltext");
    expect(resolveSearchStrategy({} as any, "mysql")).toBe("like");
    // Declared structure for another dialect does not leak across.
    expect(resolveSearchStrategy({ virtualTable: { tableName: "x" } } as any, "postgresql")).toBe("like");
    expect(resolveSearchStrategy({ strategy: "auto", tsvector: {} } as any, "postgresql")).toBe("tsvector");
  });
});

describe("LIKE conditions", () => {
  const cols = getTableColumns(items) as any;
  it("escapes wildcards literally in contains and prefix modes", () => {
    expect(escapeLikePattern("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
    expect(sq(buildLikeCondition(cols.title, "a%b", sql, "sqlite")).params).toEqual(["%a\\%b%"]);
    expect(sq(buildLikeCondition(cols.title, "a%b", sql, "sqlite", "prefix")).params).toEqual(["a\\%b%"]);
    expect(sq(buildLikeCondition(cols.title, "x", sql)).sql).toContain("ESCAPE '\\'");
  });

  it("postgres uses ILIKE; mysql doubles the escape literal", () => {
    const pgItems = pgTable("items", { title: pgText("title") });
    const pgQ = pg(buildLikeCondition((getTableColumns(pgItems) as any).title, "Ab", sql, "postgresql"));
    expect(pgQ.sql).toContain("ILIKE");
    const myItems = mysqlTable("items", { title: varchar("title", { length: 64 }) });
    const myQ = my(buildLikeCondition((getTableColumns(myItems) as any).title, "Ab", sql, "mysql"));
    expect(myQ.sql).toContain("ESCAPE '\\\\'");
    expect(myQ.sql).not.toContain("ILIKE");
  });
});

describe("FTS5 match restriction (H16)", () => {
  it("no restriction when all fields are allowed or none configured", () => {
    expect(buildFts5MatchQuery("hono*", ["title", "body"])).toBe("hono*");
    expect(buildFts5MatchQuery("hono*", ["title"], ["title", "extra"])).toBe("hono*");
    expect(buildFts5MatchQuery("hono*", [])).toBe("hono*");
    expect(buildFts5MatchQuery("", ["title"])).toBe("");
  });

  it("denied fields are excluded from the MATCH column filter", () => {
    expect(buildFts5MatchQuery("hono*", ["title", "body"], ["title"]))
      .toBe('{"title"} : (hono*)');
    expect(buildFts5MatchQuery("hono*", ["title", "body"], [])).toBe("");
    // Non-identifier allowed names never reach the query text.
    expect(buildFts5MatchQuery("hono*", ["title", "body"], ["title", 'x" OR "y']))
      .toBe('{"title"} : (hono*)');
  });

  it("subquery is an empty set when nothing is searchable", () => {
    const empty = sq(buildFts5Subquery("items_fts", "hono*", undefined, ["title"], sql, []));
    expect(empty.sql).toContain("SELECT NULL WHERE 1 = 0");
    const real = sq(buildFts5Subquery("items_fts", "hono*", undefined, ["title"], sql));
    expect(real.sql).toContain("SELECT rowid FROM items_fts WHERE items_fts MATCH ?");
    expect(real.params).toEqual(["hono*"]);
  });

  it("ranked query zeroes denied-field bm25 weights and binds limit/offset", () => {
    const q = sq(buildFts5RankedIdQuery({
      table: items, idColumn: (getTableColumns(items) as any).id,
      tableName: "items_fts", sanitizedQ: "hono*",
      weights: { title: 10, body: 1 }, fields: ["title", "body"],
      allowedFields: ["title"], limit: 20, offset: 40, sqlTag: sql,
    }));
    expect(q.sql).toContain("bm25(items_fts, 10, 0)");
    expect(q.sql).toContain("MATCH ?");
    expect(q.params).toEqual(['{"title"} : (hono*)', 20, 40]);
    expect(q.sql).toContain("ORDER BY __rank ASC");
  });

  it("ranked query without weights/condition uses plain bm25", () => {
    const q = sq(buildFts5RankedIdQuery({
      table: items, idColumn: (getTableColumns(items) as any).id,
      tableName: "items_fts", sanitizedQ: "hono*",
      weights: undefined, fields: [], limit: 5, offset: 0, sqlTag: sql,
    }));
    expect(q.sql).toContain("bm25(items_fts)");
    expect(q.sql).not.toContain("AND (");
  });

  it("deprecated order expression still renders weighted and unweighted forms", () => {
    const idCol = (getTableColumns(items) as any).id;
    expect(buildFts5OrderExpression("items_fts", undefined, [], "", idCol, sql)).toBeUndefined();
    const weighted = sq(buildFts5OrderExpression(
      "items_fts", { title: 5 }, ["title", "body"], "hono*", idCol, sql));
    expect(weighted.sql).toContain("bm25(items_fts, 5, 1)");
    expect(weighted.params).toEqual(["hono*"]);
    const plain = sq(buildFts5OrderExpression("items_fts", undefined, [], "hono*", idCol, sql));
    expect(plain.sql).toContain("bm25(items_fts)");
  });
});

describe("tsvector / fulltext conditions", () => {
  it("tsvector column form binds language and query", () => {
    const pgItems = pgTable("items", { title: pgText("title"), searchVector: pgText("search_vector") });
    const cols = getTableColumns(pgItems) as any;
    const q = pg(buildTsvectorCondition(
      { column: "searchVector", language: "simple" } as any, ["title"], "hono", cols, sql));
    expect(q.sql).toContain("@@ websearch_to_tsquery");
    expect(q.params).toEqual(["simple", "hono"]);
  });

  it("tsvector dynamic form coalesces fields, defaults language, falls back when column missing", () => {
    const pgItems = pgTable("items", { title: pgText("title"), body: pgText("body") });
    const cols = getTableColumns(pgItems) as any;
    const q = pg(buildTsvectorCondition(undefined, ["title", "body"], "hono", cols, sql));
    expect(q.sql).toContain("to_tsvector");
    expect(q.sql).toContain("coalesce");
    expect(q.params).toEqual(["english", "english", "hono"]); // to_tsvector + websearch lang
    const missing = pg(buildTsvectorCondition(
      { column: "nope" } as any, ["title"], "hono", cols, sql));
    expect(missing.sql).toContain("to_tsvector");
  });

  it("fulltext sanitize strips boolean operators; empty yields null condition", () => {
    expect(sanitizeFulltextQuery('widg +evil* "x" -y (z)')).toBe("+widg* +evil* +x* +y* +z*");
    expect(sanitizeFulltextQuery("")).toBe("");
    expect(sanitizeFulltextQuery(undefined as any)).toBe("");
    expect(sanitizeFulltextQuery("!!!")).toBe("");
    const myItems = mysqlTable("items", { title: varchar("title", { length: 64 }) });
    const cols = getTableColumns(myItems) as any;
    expect(buildFulltextCondition(["title"], "!!!", cols, sql)).toBeNull();
    expect(buildFulltextCondition([], "hono", cols, sql)).toBeNull();
    const q = my(buildFulltextCondition(["title"], "hono", cols, sql));
    expect(q.sql).toContain("MATCH");
    expect(q.params).toEqual(["+hono*"]);
  });
});

describe("indexableSearchFields (H16)", () => {
  it("hidden and non-public FLAC fields are never indexed", () => {
    const config = {
      search: { fields: ["title", "body", "salary", "notes"] },
      hidden: ["notes"],
      fields: {
        title: { read: true },
        body: {},
        salary: { read: ["admin"] },
      },
    };
    expect(indexableSearchFields(config)).toEqual(["title", "body"]);
    expect(indexableSearchFields({})).toEqual([]);
    expect(indexableSearchFields(undefined)).toEqual([]);
    expect(indexableSearchFields({ search: { fields: ["a"] }, fields: { a: { read: false } } }))
      .toEqual([]);
  });
});

/** Minimal adapter double recording the subqueries the engine builds. */
function fakeAdapter() {
  const built: any[] = [];
  const chain = () => {
    const c: any = { built };
    for (const m of ["select", "from", "where", "innerJoin"]) {
      c[m] = (...args: any[]) => { built.push([m, ...args]); return c; };
    }
    return c;
  };
  return {
    built,
    getOperators: () => ({ eq, and, or }),
    getSql: () => sql,
    getColumns: (t: any) => getTableColumns(t),
    getColumn: (t: any, name: string) => (getTableColumns(t) as any)[name],
    getDb: () => chain(),
  };
}

describe("buildSearchSubqueries", () => {
  const baseConfig = {
    name: "items", table: items,
    search: { fields: ["title", "body"] },
  };

  it("no query or no search config builds nothing", () => {
    const adapter = fakeAdapter();
    expect(buildSearchSubqueries({
      adapter, config: baseConfig, q: "", fields: ["title"],
      strategy: "like", dialect: "sqlite",
    })).toEqual({ local: [], relation: [], all: [] });
    expect(buildSearchSubqueries({
      adapter, config: { name: "x", table: items }, q: "hono", fields: ["title"],
      strategy: "like", dialect: "sqlite",
    }).all).toEqual([]);
  });

  it("fts5 without virtual table is loud; punctuation-only query matches nothing locally", () => {
    const adapter = fakeAdapter();
    expect(() => buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: ["title"],
      strategy: "fts5", dialect: "sqlite",
    })).toThrow(/virtualTable\.tableName/);
    const config = { ...baseConfig, search: { fields: ["title"], virtualTable: { tableName: "items_fts" } } };
    expect(buildSearchSubqueries({
      adapter, config, q: "!!!", fields: ["title"], strategy: "fts5", dialect: "sqlite",
    }).local).toEqual([]);
    const ok = buildSearchSubqueries({
      adapter, config, q: "hono", fields: ["title"], strategy: "fts5", dialect: "sqlite",
    });
    expect(ok.local).toHaveLength(1);
    expect(sq(ok.local[0]).params).toEqual(["hono*"]);
  });

  it("fulltext/tsvector with no searchable fields refuse instead of degrading", () => {
    const adapter = fakeAdapter();
    expect(() => buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: [],
      strategy: "fulltext", dialect: "mysql",
    })).toThrow(/fulltext.*searchable fields/);
    expect(() => buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: [],
      strategy: "tsvector", dialect: "postgresql",
    })).toThrow(/tsvector.*searchable fields/);
  });

  it("fulltext punctuation-only query builds no local subquery", () => {
    const adapter = fakeAdapter();
    const res = buildSearchSubqueries({
      adapter, config: baseConfig, q: "!!!", fields: ["title"],
      strategy: "fulltext", dialect: "mysql",
    });
    expect(res.local).toEqual([]);
  });

  it("like strategy with tenant condition; forceLike overrides fts5", () => {
    const adapter = fakeAdapter();
    const tenantCondition = eq((getTableColumns(items) as any).tenantId, "t1");
    const res = buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: ["title"],
      strategy: "like", dialect: "sqlite", tenantCondition,
    });
    expect(res.local).toHaveLength(1);
    const forced = buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: ["title"],
      strategy: "fts5", dialect: "sqlite", forceLike: true,
    });
    expect(forced.local).toHaveLength(1);
    // No fields allowed -> no local LIKE subquery (denied-field oracle).
    expect(buildSearchSubqueries({
      adapter, config: baseConfig, q: "hono", fields: [],
      strategy: "like", dialect: "sqlite",
    }).local).toEqual([]);
  });

  it("tsvector precomputed column is bypassed when caller may not read every field", () => {
    const adapter = fakeAdapter();
    const config = {
      ...baseConfig,
      search: { fields: ["title", "body"], tsvector: { column: "title" } },
    };
    const restricted = buildSearchSubqueries({
      adapter, config, q: "hono", fields: ["title"],
      strategy: "tsvector", dialect: "postgresql",
    });
    expect(restricted.local).toHaveLength(1);
    const whereArgs = adapter.built.filter(([m]) => m === "where").map(([, a]) => a);
    // Dynamic vector (to_tsvector) rather than the stored column.
    expect(pg(whereArgs[whereArgs.length - 1]).sql).toContain("to_tsvector");
  });

  it("relation search: one/many/pivot, hidden fields excluded, unknown names skipped", () => {
    const adapter = fakeAdapter();
    const config = {
      name: "items", table: items,
      search: { fields: ["title"], relations: ["author", "comments", "tags", "missing", "empty"] },
      relations: {
        one: [{ name: "author", table: authors, foreignKey: "authorId", referenceKey: "id", search: ["name", "secret"], hidden: ["secret"] }],
        many: [
          { name: "comments", table: comments, foreignKey: "itemId", search: ["body"] },
          { name: "empty", table: comments, foreignKey: "itemId", search: ["body"], hidden: ["body"] },
        ],
        pivots: [{
          name: "tags", table: itemTags, targetTable: tags,
          foreignKey: "itemId", referenceKey: "tagId", targetReferenceKey: "id",
          search: ["label"],
        }],
      },
    };
    const res = buildSearchSubqueries({
      adapter, config, q: "hono", fields: ["title"], strategy: "like", dialect: "sqlite",
    });
    expect(res.local).toHaveLength(1);
    expect(res.relation).toHaveLength(3);
    expect(res.all).toHaveLength(4);
    const joins = adapter.built.filter(([m]) => m === "innerJoin");
    expect(joins).toHaveLength(2); // one + pivot; many needs no join
  });
});

describe("syncVirtualTableRecord failure injection", () => {
  const vt = { tableName: "items_fts", sync: "hooks" } as any;

  it("no-ops when sync is not hooks, table missing, or record has no id", async () => {
    const tx: any = { getSql: () => sql, execute: vi.fn(async () => {}) };
    await syncVirtualTableRecord("create", { id: 1, title: "x" }, { tableName: "t" } as any, ["title"], tx);
    await syncVirtualTableRecord("create", { id: 1 }, { sync: "hooks" } as any, ["title"], tx);
    await syncVirtualTableRecord("create", { title: "x" }, vt, ["title"], tx);
    await syncVirtualTableRecord("create", null, vt, ["title"], tx);
    await syncVirtualTableRecord("create", { id: 1 }, undefined, ["title"], tx);
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it("create inserts rowid + fields, nulls become empty strings", async () => {
    const calls: any[] = [];
    const tx: any = { getSql: () => sql, execute: async (q: any) => { calls.push(q); } };
    await syncVirtualTableRecord("create", { id: 3, title: "hono", body: null }, vt, ["title", "body"], tx);
    expect(calls).toHaveLength(1);
    const q = sq(calls[0]);
    expect(q.sql).toContain('INSERT INTO items_fts (rowid, "title", "body")');
    expect(q.params).toEqual([3, "hono", ""]);
    // Empty indexable set: create writes nothing.
    await syncVirtualTableRecord("create", { id: 3 }, vt, [], tx);
    expect(calls).toHaveLength(1);
  });

  it("update deletes then re-inserts; delete removes; empty fields still purge stale rows", async () => {
    const calls: any[] = [];
    const tx: any = { getSql: () => sql, execute: async (q: any) => { calls.push(sq(q).sql); } };
    await syncVirtualTableRecord("update", { id: 3, title: "new" }, vt, ["title"], tx);
    expect(calls[0]).toContain("DELETE FROM items_fts WHERE rowid");
    expect(calls[1]).toContain("INSERT INTO items_fts");
    calls.length = 0;
    await syncVirtualTableRecord("update", { id: 3 }, vt, [], tx);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("DELETE");
    calls.length = 0;
    await syncVirtualTableRecord("delete", { id: 3, title: "x" }, vt, ["title"], tx);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("DELETE FROM items_fts WHERE rowid");
  });

  it("external-content tables fall back to the 'delete' command form", async () => {
    const calls: string[] = [];
    let first = true;
    const tx: any = {
      getSql: () => sql,
      execute: async (q: any) => {
        calls.push(sq(q).sql);
        if (first) { first = false; throw new Error("cannot DELETE from contentless"); }
      },
    };
    await syncVirtualTableRecord("delete", { id: 3, title: "x" }, vt, ["title"], tx);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("VALUES ('delete'");
  });

  it("sync failure warns and never throws into the write", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tx: any = {
      getSql: () => sql,
      execute: async () => { throw new Error("fts table gone"); },
    };
    await expect(syncVirtualTableRecord("create", { id: 1, title: "x" }, vt, ["title"], tx))
      .resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Virtual table sync failed"));
    warn.mockRestore();
  });

  it("falls back to db.run / db.execute; a db with neither warns instead of throwing", async () => {
    const runCalls: any[] = [];
    const txRun: any = { getSql: () => sql, getDb: () => ({ run: async (q: any) => runCalls.push(q) }) };
    await syncVirtualTableRecord("create", { id: 1, title: "x" }, vt, ["title"], txRun);
    expect(runCalls).toHaveLength(1);
    const execCalls: any[] = [];
    const txExec: any = { getSql: () => sql, getDb: () => ({ execute: async (q: any) => execCalls.push(q) }) };
    await syncVirtualTableRecord("create", { id: 1, title: "x" }, vt, ["title"], txExec);
    expect(execCalls).toHaveLength(1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const txNone: any = { getSql: () => sql, getDb: () => ({}) };
    await expect(syncVirtualTableRecord("create", { id: 1, title: "x" }, vt, ["title"], txNone))
      .resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("invalidSearchConfig is a 500 with a stable code", () => {
    const err = invalidSearchConfig("nope");
    expect(err.status).toBe(500);
    expect(err.code).toBe("INVALID_SEARCH_CONFIG");
    expect(err.message).toBe("nope");
  });
});
