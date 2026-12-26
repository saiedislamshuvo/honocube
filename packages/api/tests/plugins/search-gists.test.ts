import { describe, it, expect, afterAll } from "vitest";
import {
  fts5SearchGist,
  tsvectorSearchGist,
  fulltextSearchGist,
  searchGists,
} from "../../src/data/search/gists.js";
import {
  assertSearchIdentifier,
  buildFts5Subquery,
  buildTsvectorCondition,
  buildFulltextCondition,
  resolveSearchStrategy,
  syncVirtualTableRecord,
} from "../../src/data/search/engine.js";
import { sql } from "drizzle-orm";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
} from "../fixtures/dialect-harness.js";

/**
 * Search gists + FTS identifier validation (table-ports Phase 1).
 * Gist DDL executes live on sqlite/pglite/miniflare; mysql is
 * SQL-generation only (labelled simulated).
 */

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

describe("search gist generation", () => {
  it("renders matching DDL + config per dialect", () => {
    const [fts, ts, ft] = searchGists({ table: "posts", fields: ["title", "body"] });
    expect(fts!.sql).toContain('CREATE VIRTUAL TABLE "posts_fts" USING fts5(');
    expect(fts!.config).toContain('virtualTable: { tableName: "posts_fts", sync: "hooks" }');
    expect(ts!.sql).toContain("GENERATED ALWAYS AS (to_tsvector('english'");
    expect(ts!.sql).toContain('USING GIN ("search_vector")');
    expect(ts!.config).toContain('tsvector: { column: "searchVector"');
    expect(ft!.sql).toBe(
      "ALTER TABLE `posts` ADD FULLTEXT INDEX `ft_posts_search` (`title`, `body`);"
    );
    expect(ft!.config).toContain('fulltext: { index: "ft_posts_search" }');
  });

  it("rejects non-identifier table/field/index names", () => {
    expect(() => fts5SearchGist({ table: "posts;drop", fields: ["title"] }))
      .toThrow(/INVALID_SEARCH_CONFIG|Invalid search/);
    expect(() => tsvectorSearchGist({ table: "posts", fields: ["ti tle"] }))
      .toThrow(/Invalid search/);
    expect(() => fulltextSearchGist({ table: "posts", fields: [] }))
      .toThrow(/at least one field/);
    expect(() => assertSearchIdentifier("a-b", "field name"))
      .toThrow(/Invalid search field name/);
  });
});

for (const dialect of ["sqlite", "d1"] as const) {
  describe(`fts5 gist execution — ${dialectLabel(dialect)}`, () => {
    it("creates the virtual table and MATCH finds synced rows", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(
        `CREATE TABLE posts (id INTEGER PRIMARY KEY, title TEXT, body TEXT);
         INSERT INTO posts VALUES (1, 'Hello world', 'A first post');`
      );
      await harness.execSql(fts5SearchGist({ table: "posts", fields: ["title", "body"] }).sql);
      await harness.execSql(
        `INSERT INTO posts_fts (rowid, title, body) VALUES (1, 'Hello world', 'A first post')`
      );
      const { rows } = dialect === "d1"
        ? { rows: (await harness.client.prepare(
            "SELECT rowid FROM posts_fts WHERE posts_fts MATCH 'hello*'"
          ).all()).results }
        : { rows: await harness.client.execute(
            "SELECT rowid FROM posts_fts WHERE posts_fts MATCH 'hello*'"
          ).then((r: any) => r.rows) };
      expect(rows).toHaveLength(1);
    });
  });
}

describe("tsvector gist execution — postgresql via pglite (live)", () => {
  it("adds the generated column + GIN index and @@ matches", { timeout: 60_000 }, async (ctx) => {
    const harness = await setupDialect("postgresql");
    if (!harness) {
      ctx.skip("pglite driver not installed");
      return;
    }
    harnesses.push(harness);
    await harness.execSql(
      `CREATE TABLE posts (id serial PRIMARY KEY, title text, body text);
       INSERT INTO posts (title, body) VALUES ('Hello world', 'A first post');`
    );
    await harness.execSql(
      tsvectorSearchGist({ table: "posts", fields: ["title", "body"] }).sql
    );
    const result = await harness.client.query(
      `SELECT id FROM posts WHERE search_vector @@ websearch_to_tsquery('english', 'hello')`
    );
    expect(result.rows).toHaveLength(1);
  });
});

describe("FTS identifier validation in the engine", () => {
  it("refuses crafted virtual-table and field names", () => {
    expect(() =>
      resolveSearchStrategy(
        { strategy: "fts5", virtualTable: { tableName: "x; DROP TABLE y" } } as any,
        "sqlite"
      )
    ).toThrow(/Invalid search virtual table name/);
    expect(() =>
      buildFts5Subquery("posts_fts", "hello*", undefined, ["ti-tle"], sql)
    ).toThrow(/Invalid search field name/);
    expect(() =>
      buildTsvectorCondition(undefined, ["nope"], "q", {}, sql)
    ).toThrow(/not a column/);
    expect(() =>
      buildFulltextCondition(["nope"], "q", {}, sql)
    ).toThrow(/not a column/);
  });

  it("sync refuses crafted identifiers loudly instead of warning", async () => {
    await expect(
      syncVirtualTableRecord(
        "create",
        { id: 1, title: "x" },
        { tableName: "x;drop", sync: "hooks" } as any,
        ["title"],
        { getSql: () => sql } as any
      )
    ).rejects.toThrow(/Invalid search virtual table name/);
  });
});
