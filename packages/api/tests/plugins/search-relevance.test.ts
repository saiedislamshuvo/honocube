import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";
import { escapeLikePattern, buildLikeCondition } from "../../src/data/search/engine.js";
import { sql } from "drizzle-orm";

const validator = z.object({
  title: z.string(),
  content: z.string().optional(),
  slug: z.string().optional(),
  status: z.string().optional(),
});

async function seedFts(client: any, rows: Array<[number, string, string]>) {
  await client.execute(`CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(title, content)`);
  for (const [id, title, content] of rows) {
    await client.execute({
      sql: `INSERT INTO posts_fts(rowid, title, content) VALUES (?, ?, ?)`,
      args: [id, title, content],
    });
  }
}

describe("P0.4 search relevance, LIKE escaping, denied fields (H16)", () => {
  it("escapeLikePattern escapes %, _ and backslash literally", () => {
    expect(escapeLikePattern("100%")).toBe("100\\%");
    expect(escapeLikePattern("a_b")).toBe("a\\_b");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
    expect(escapeLikePattern("plain")).toBe("plain");
  });

  it("writes the LIKE escape clause per dialect", () => {
    const sqlText = (cond: any): string =>
      cond.queryChunks.map((chunk: any) =>
        Array.isArray(chunk?.value) ? chunk.value.join("") :
        chunk?.queryChunks ? sqlText(chunk) : "").join("");
    // MySQL SQL text needs ESCAPE '\\' (the literal holds two chars,
    // parsed to one); SQLite/PostgreSQL take ESCAPE '\' directly.
    expect(sqlText(buildLikeCondition(sql.raw('"title"'), "100%", sql, "mysql")))
      .toContain(String.raw`ESCAPE '\\'`);
    expect(sqlText(buildLikeCondition(sql.raw('"title"'), "100%", sql, "sqlite")))
      .toContain(String.raw`ESCAPE '\'`);
    expect(sqlText(buildLikeCondition(sql.raw('"title"'), "100%", sql, "sqlite")))
      .not.toContain(String.raw`ESCAPE '\\'`);
  });

  it("ranks by bm25 with id ASC tie-break and paginates by offset", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", weights: { title: 5, content: 1 } } },
    });
    // Identical docs tie on bm25 -> id ASC. Title match outranks content-only.
    const a: any = await adapter.insert(posts, { title: "alpha report", content: "filler words here" });
    const b: any = await adapter.insert(posts, { title: "alpha report", content: "filler words here" });
    const c: any = await adapter.insert(posts, { title: "other", content: "alpha" });
    await adapter.insert(posts, { title: "unrelated", content: "nothing" });
    await seedFts(client, [
      [a.id, "alpha report", "filler words here"],
      [b.id, "alpha report", "filler words here"],
      [c.id, "other", "alpha"],
    ]);

    const page1 = await (await resource.request("/?q=alpha&limit=2&page=1")).json();
    expect(page1.meta.total).toBe(3);
    expect(page1.data.map((r: any) => r.id)).toEqual([a.id, b.id]);
    const page2 = await (await resource.request("/?q=alpha&limit=2&page=2")).json();
    expect(page2.data.map((r: any) => r.id)).toEqual([c.id]);
  });

  it("applies scope/softDelete/filter before the ranked LIMIT", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"], softDelete: "deletedAt",
      filter: { allow: ["status"] },
      scope: (cols: any, ops: any) => ops.eq(cols.tenantId, "t1"),
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", weights: { title: 5, content: 1 } } },
    });
    // Strongest matches are each excluded by a different predicate; the
    // one-row page must still be filled by the best visible match.
    const otherTenant: any = await adapter.insert(posts, { title: "alpha alpha alpha", content: "alpha", tenantId: "t2", status: "published" });
    const trashed: any = await adapter.insert(posts, { title: "alpha alpha", content: "alpha", tenantId: "t1", status: "published", deletedAt: "2026-01-01" });
    const draft: any = await adapter.insert(posts, { title: "alpha alpha", content: "x", tenantId: "t1", status: "draft" });
    const visible: any = await adapter.insert(posts, { title: "alpha", content: "x", tenantId: "t1", status: "published" });
    await seedFts(client, [
      [otherTenant.id, "alpha alpha alpha", "alpha"],
      [trashed.id, "alpha alpha", "alpha"],
      [draft.id, "alpha alpha", "x"],
      [visible.id, "alpha", "x"],
    ]);

    const res = await (await resource.request("/?q=alpha&status=published&limit=1")).json();
    expect(res.meta.total).toBe(1);
    expect(res.data.map((r: any) => r.id)).toEqual([visible.id]);
  });

  it("appends relation-only matches after local ranked matches", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      relations: { many: [{ name: "comments", table: comments, foreignKey: "postId",
        referenceKey: "id", search: ["content"],
        schema: z.object({ author: z.string(), content: z.string() }) }] },
      search: { fields: ["title", "content"], relations: ["comments"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", weights: { title: 5, content: 1 } } },
    });
    const relationOnly: any = await adapter.insert(posts, { title: "plain", content: "plain" });
    await adapter.insert(comments, { postId: relationOnly.id, author: "x", content: "alpha discussion" });
    const strong: any = await adapter.insert(posts, { title: "alpha alpha", content: "alpha" });
    const weak: any = await adapter.insert(posts, { title: "other", content: "alpha" });
    // A post matching both locally and via relation appears once, ranked.
    await adapter.insert(comments, { postId: weak.id, author: "x", content: "alpha too" });
    await seedFts(client, [
      [relationOnly.id, "plain", "plain"],
      [strong.id, "alpha alpha", "alpha"],
      [weak.id, "other", "alpha"],
    ]);

    const page1 = await (await resource.request("/?q=alpha&limit=2&page=1")).json();
    expect(page1.meta.total).toBe(3);
    expect(page1.data.map((r: any) => r.id)).toEqual([strong.id, weak.id]);
    const page2 = await (await resource.request("/?q=alpha&limit=2&page=2")).json();
    expect(page2.data.map((r: any) => r.id)).toEqual([relationOnly.id]);
  });

  it("rejects relevance ranking combined with cursor pagination (400)", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    const a: any = await adapter.insert(posts, { title: "alpha", content: "x" });
    await seedFts(client, [[a.id, "alpha", "x"]]);
    const cursor = Buffer.from(JSON.stringify({ id: a.id })).toString("base64url");

    for (const url of [
      `/?q=alpha&sort=relevance&cursor=${cursor}`,
      `/?q=alpha&cursor=${cursor}`, // implicit relevance
      `/?q=alpha&sort=relevance&after=${cursor}`,
    ]) {
      const res = await resource.request(url);
      expect(res.status, url).toBe(400);
      expect((await res.json()).error.code).toBe("RELEVANCE_CURSOR_UNSUPPORTED");
    }
    // Explicit id sort with cursor + search still works.
    const ok = await resource.request(`/?q=alpha&sort=id&order=asc&cursor=${cursor}`);
    expect(ok.status).toBe(200);
  });

  it("honours virtualTable.maxCandidates as an explicit cap (count unchanged)", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", maxCandidates: 2 } },
    });
    const rows: Array<[number, string, string]> = [];
    for (let i = 0; i < 4; i++) {
      const p: any = await adapter.insert(posts, { title: `alpha ${i}`, content: "x" });
      rows.push([p.id, `alpha ${i}`, "x"]);
    }
    await seedFts(client, rows);
    const res = await (await resource.request("/?q=alpha&limit=10")).json();
    expect(res.meta.total).toBe(4);
    expect(res.data.length).toBe(2);
  });

  it("treats %, _ and backslash literally in LIKE search, __like filters and aggregate", async () => {
    const { adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list", "aggregate"],
      filter: { allow: ["title"] },
      search: { fields: ["title"], strategy: "like" },
    });
    await adapter.insert(posts, { title: "100% coverage" });
    await adapter.insert(posts, { title: "1000 coverage" });
    await adapter.insert(posts, { title: "a_b test" });
    await adapter.insert(posts, { title: "axb test" });
    await adapter.insert(posts, { title: "a\\b test" });

    const byQ = await (await resource.request(`/?q=${encodeURIComponent("100%")}`)).json();
    expect(byQ.data.map((r: any) => r.title)).toEqual(["100% coverage"]);
    const byUnderscore = await (await resource.request(`/?q=${encodeURIComponent("a_b")}`)).json();
    expect(byUnderscore.data.map((r: any) => r.title)).toEqual(["a_b test"]);
    const byBackslash = await (await resource.request(`/?q=${encodeURIComponent("a\\b")}`)).json();
    expect(byBackslash.data.map((r: any) => r.title)).toEqual(["a\\b test"]);
    const byFilter = await (await resource.request(`/?title__like=${encodeURIComponent("100%")}`)).json();
    expect(byFilter.data.map((r: any) => r.title)).toEqual(["100% coverage"]);
    const agg = await (await resource.request(`/aggregate?q=${encodeURIComponent("100%")}&metrics=count`)).json();
    expect(agg.data.count).toBe(1);
    const aggFilter = await (await resource.request(`/aggregate?title__like=${encodeURIComponent("a_b")}&metrics=count`)).json();
    expect(aggFilter.data.count).toBe(1);
  });

  it("escapes LIKE in the FTS-fallback path", async () => {
    const { adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title"], strategy: "fts5",
        virtualTable: { tableName: "missing_fts", sync: "hooks" } },
    });
    await adapter.insert(posts, { title: "100% coverage" });
    await adapter.insert(posts, { title: "1000 coverage" });
    const res = await (await resource.request(`/?q=${encodeURIComponent("100%")}`)).json();
    expect(res.data.map((r: any) => r.title)).toEqual(["100% coverage"]);
  });

  it("does not search FLAC-denied fields through FTS, even if already indexed", async () => {
    const { client, adapter } = await createTestDb();
    let role = "viewer";
    const app = createApp<{ Bindings: Record<string, unknown> }, { role: string }>({
      adapter, getContext: () => ({ role }),
    });
    const resource = app.defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list", "create"],
      fields: { content: { read: ["admin"] } },
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    const p: any = await adapter.insert(posts, { title: "plain title", content: "zebra secret" });
    await seedFts(client, [[p.id, "plain title", "zebra secret"]]);

    const viewer = await (await resource.request("/?q=zebra")).json();
    expect(viewer.meta.total).toBe(0);
    expect(viewer.data).toEqual([]);
    // Admin may read content, so a pre-existing index entry still matches.
    role = "admin";
    const admin = await (await resource.request("/?q=zebra")).json();
    expect(admin.data.map((r: any) => r.id)).toEqual([p.id]);

    // But hook sync must not index the restricted field in the first place.
    const created = await resource.request("/", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "another plain", content: "quokka hidden" }) });
    expect(created.status).toBe(201);
    const ftsRows = await client.execute(`SELECT title, content FROM posts_fts WHERE title LIKE '%another%'`);
    expect(ftsRows.rows.length).toBe(1);
    expect(String(ftsRows.rows[0]!.content ?? "")).not.toContain("quokka");
    const adminSearch = await (await resource.request("/?q=quokka")).json();
    expect(adminSearch.data).toEqual([]);
  });

  it("does not search hidden fields (FTS, LIKE, or relation search)", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    await client.execute(`CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(title, slug)`);
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"], hidden: ["slug"],
      relations: { many: [{ name: "comments", table: comments, foreignKey: "postId",
        referenceKey: "id", search: ["author", "content"], hidden: ["content"],
        schema: z.object({ author: z.string(), content: z.string() }) }] },
      search: { fields: ["title", "slug"], relations: ["comments"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    const p: any = await adapter.insert(posts, { title: "plain", slug: "wombat-slug" });
    await client.execute({ sql: `INSERT INTO posts_fts(rowid, title, slug) VALUES (?, ?, ?)`,
      args: [p.id, "plain", "wombat-slug"] });
    await adapter.insert(comments, { postId: p.id, author: "someone", content: "echidna note" });

    expect((await (await resource.request("/?q=wombat")).json()).data).toEqual([]);
    expect((await (await resource.request("/?q=echidna")).json()).data).toEqual([]);
    expect((await (await resource.request("/?q=someone")).json()).data.length).toBe(1);
  });
});

describe("P0.4 search edge cases", () => {
  it("rejects an invalid maxCandidates and relevance on cursor-type resources", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    await seedFts(client, []);
    const badCap = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", maxCandidates: 0 } },
    });
    const bad = await badCap.request("/?q=alpha");
    expect(bad.status).toBe(500);
    expect((await bad.json()).error.code).toBe("INVALID_SEARCH_CONFIG");

    const cursorType = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      pagination: { type: "cursor" },
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    expect((await cursorType.request("/?q=alpha")).status).toBe(400);
    expect((await cursorType.request("/?q=alpha&sort=id")).status).toBe(200);
  });

  it("aggregate search does not count FLAC-denied FTS matches", async () => {
    const { client, adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list", "aggregate"],
      fields: { content: { read: ["admin"] } },
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    const p: any = await adapter.insert(posts, { title: "plain", content: "zebra secret" });
    await seedFts(client, [[p.id, "plain", "zebra secret"]]);
    const agg = await (await resource.request("/aggregate?q=zebra&metrics=count")).json();
    expect(agg.data.count).toBe(0);
  });
});
