import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";

/**
 * Phase 3 (epic #384): shared write pipeline bypass regressions.
 * Every test is named for the hole it closes: a write surface that used
 * to skip or reorder authorize / FLAC / workflow / validator / effects.
 */
describe("shared write pipeline bypasses", () => {
  const json = (body: any) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const workflow = {
    field: "status",
    initial: "draft",
    states: { draft: { editable: true }, confirmed: { editable: false } },
    transitions: [{ from: "draft", to: "confirmed" }],
  };

  function capture() {
    const audit: any[] = [];
    const outbox: any[] = [];
    const events: any[] = [];
    const plugin = {
      name: "capture",
      apiVersion: 1,
      capabilities: { auditSink: true, outboxSink: true },
      register() {},
      auditSink: (entry: any) => { audit.push(entry); },
      outboxSink: (entry: any) => { outbox.push(entry); },
    };
    return { audit, outbox, events, plugin };
  }

  it("hook reintroducing FLAC-denied field, foreign tenant and non-initial status is neutralized on create", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      tenancy: { field: "tenantId", resolve: () => "tenant-a" },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({
        title: z.string(), price: z.number().optional(),
        status: z.string().optional(), tenantId: z.string().optional(),
      }),
      fields: { price: { write: false } },
      workflow,
      hooks: {
        beforeCreate: (data: any) => ({ ...data, price: 999, tenantId: "evil", status: "confirmed" }),
      },
    } as any);

    const res = await resource.request("/", json({ title: "x" }));
    expect(res.status).toBe(201);
    const row: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.title, "x") });
    expect(row.price).not.toBe(999);
    expect(row.tenantId).toBe("tenant-a");
    expect(row.status).toBe("draft");
  });

  it("validator transform reintroducing a FLAC-denied field is neutralized on update", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional(), price: z.number().optional() })
        .transform((v) => ({ ...v, price: 777 })),
      fields: { price: { write: false } },
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", price: 5 });

    const res = await resource.request(`/${seed.id}`, { ...json({ title: "b" }), method: "PATCH" });
    expect(res.status).toBe(200);
    const row: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, seed.id) });
    expect(row.title).toBe("b");
    expect(row.price).toBe(5);
  });

  it("status set via batch-update is rejected and nothing is written", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["create", "update", "batch-update"],
      validator: z.object({ title: z.string().optional(), status: z.string().optional() }),
      workflow,
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", status: "draft" });

    const res = await resource.request("/batch-update", {
      ...json({ ids: [seed.id], data: { title: "b", status: "confirmed" } }), method: "PATCH",
    });
    expect(res.status).toBe(403);
    const row: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, seed.id) });
    expect(row.title).toBe("a");
    expect(row.status).toBe("draft");
  });

  it("single PATCH emits audit, outbox and event effects with source=single", async () => {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({
      adapter, plugins: [cap.plugin], audit: { mode: "sync" },
      onEvent: (e: any) => cap.events.push(e),
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["create", "update"],
      validator: z.object({ title: z.string().optional(), price: z.number().optional() }),
      audit: true, outbox: true,
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", price: 0 });

    const res = await resource.request(`/${seed.id}`, {
      ...json({ price: 1 }), method: "PATCH",
    });
    expect(res.status).toBe(200);
    expect(cap.audit).toHaveLength(1);
    expect(cap.audit[0].action).toBe("update");
    expect(cap.audit[0].metadata.source).toBe("single");
    expect(cap.outbox).toHaveLength(1);
    expect(cap.outbox[0].event).toBe("update");
    expect(cap.outbox[0].payload.source).toBe("single");
    expect(cap.events.some((e) => e.type === "update")).toBe(true);
  });

  it("batch hook id substitution is re-checked; out-of-scope batch fails atomically with zero audit", async () => {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({
      adapter, plugins: [cap.plugin], audit: { mode: "sync" },
      getContext: () => ({ tenantId: "tenant-1" }),
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-update"],
      scope: (cols: any, { eq }: any, ctx: any) => eq(cols.tenantId, ctx.tenantId),
      validator: z.object({ title: z.string().optional() }),
      audit: true,
      hooks: {
        beforeBatchUpdate: (ids: any[], data: any) => ({ ids: [...ids, 999999], data }),
      },
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", tenantId: "tenant-1" });

    const res = await resource.request("/batch-update", {
      ...json({ ids: [seed.id], data: { title: "b" } }), method: "PATCH",
    });
    expect(res.status).toBe(404);
    const row: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, seed.id) });
    expect(row.title).toBe("a");
    expect(cap.audit).toHaveLength(0);
  });

  it("batch audit/outbox are per-record with source=batch and version is bumped", async () => {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({ adapter, plugins: [cap.plugin], audit: { mode: "sync" } } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-update"],
      validator: z.object({ title: z.string().optional() }),
      versionControl: true,
      audit: true, outbox: true,
    } as any);
    const a: any = await adapter.insert(posts, { title: "a", version: 1 });
    const b: any = await adapter.insert(posts, { title: "b", version: 3 });

    const res = await resource.request("/batch-update", {
      ...json({ ids: [a.id, b.id], data: { title: "z" } }), method: "PATCH",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).updated).toBe(2);
    expect(cap.audit.map((e) => e.recordId).sort()).toEqual([a.id, b.id].sort());
    expect(cap.audit.every((e) => e.action === "update" && e.metadata.source === "batch")).toBe(true);
    expect(cap.outbox).toHaveLength(2);
    expect(cap.outbox.every((e) => e.event === "update" && e.payload.source === "batch")).toBe(true);
    const rowB: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, b.id) });
    expect(rowB.version).toBe(4);
  });

  it("outbox is not persisted when batch preparation fails", async () => {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({ adapter, plugins: [cap.plugin], audit: { mode: "sync" } } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-update"],
      validator: z.object({ title: z.string().optional(), status: z.string().optional() }),
      workflow, audit: true, outbox: true,
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", status: "draft" });
    const res = await resource.request("/batch-update", {
      ...json({ ids: [seed.id], data: { status: "confirmed" } }), method: "PATCH",
    });
    expect(res.status).toBe(403);
    expect(cap.outbox).toHaveLength(0);
    expect(cap.audit).toHaveLength(0);
  });

  async function importSetup(extra: any = {}, appExtra: any = {}) {
    const { adapter, client } = await createTestDb();
    const cap = capture();
    const app = createApp({
      adapter,
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] }), cap.plugin],
      audit: { mode: "sync" },
      ...appExtra,
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["create", "update", "import"],
      validator: z.object({
        title: z.string(), slug: z.string().optional(),
        status: z.string().optional(), price: z.number().optional(),
      }),
      audit: true, outbox: true,
      ...extra,
    } as any);
    return { adapter, client, cap, resource };
  }

  it("import status set is a row error while sibling rows are written; audit/outbox carry source=import", async () => {
    const { adapter, cap, resource } = await importSetup({ workflow });
    const existing: any = await adapter.insert(posts, { title: "old", slug: "s1", status: "draft" });

    const res = await resource.request("/import", json({ rows: [
      { title: "new", slug: "s2" },
      { title: "hijack", slug: "s1", status: "confirmed" },
    ] }));
    expect(res.status).toBe(200);
    const { results } = await res.json();
    expect(results.creates).toHaveLength(1);
    expect(results.errors).toHaveLength(1);
    expect(results.errors[0].index).toBe(1);
    const row: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, existing.id) });
    expect(row.status).toBe("draft");
    expect(cap.audit.every((e) => e.metadata.source === "import")).toBe(true);
    expect(cap.outbox.every((e) => e.payload.source === "import")).toBe(true);
  });

  it("import locked or unauthorized row is a row error, other rows still written", async () => {
    const { adapter, resource } = await importSetup({
      workflow,
      authorize: async (_ctx: any, action: string, record?: any) =>
        !(action === "update" && record?.slug === "locked"),
    });
    await adapter.insert(posts, { title: "locked", slug: "locked", status: "confirmed" });
    await adapter.insert(posts, { title: "open", slug: "open", status: "draft" });

    const res = await resource.request("/import", json({ rows: [
      { title: "changed", slug: "locked" },
      { title: "changed-open", slug: "open" },
    ] }));
    const { results } = await res.json();
    expect(results.errors).toHaveLength(1);
    expect(results.updates).toHaveLength(1);
    const open: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.slug, "open") });
    expect(open.title).toBe("changed-open");
  });

  it("import preview is a dry run: no writes, no audit/outbox, no naming consumption", async () => {
    const { adapter, cap, resource } = await importSetup({
      namingSeries: { field: "slug", prefix: "PO-" },
    });
    // Observable contract: preview writes nothing at all.
    const res = await resource.request("/import", json({ rows: [{ title: "preview-only" }], dryRun: true }));
    expect(res.status).toBe(200);
    const { results } = await res.json();
    expect(results.creates).toHaveLength(1);
    const rows: any[] = await adapter.findMany(posts, { where: () => undefined });
    expect(rows).toHaveLength(0);
    expect(cap.audit).toHaveLength(0);
    expect(cap.outbox).toHaveLength(0);
  });

  it("import nested children are validated and tenant-stamped like single create", async () => {
    const { adapter, resource } = await importSetup({
      relations: {
        many: [{
          name: "comments", table: comments, foreignKey: "postId",
          schema: z.object({ author: z.string(), content: z.string() }),
        }],
      },
    });
    const res = await resource.request("/import", json({ rows: [
      { title: "parent", slug: "p1", comments: [{ author: "a", content: "hi" }] },
      { title: "bad-child", slug: "p2", comments: [{ author: "a" }] },
    ] }));
    const { results } = await res.json();
    expect(results.creates).toHaveLength(1);
    expect(results.errors).toHaveLength(1);
    const children: any[] = await adapter.findMany(comments, { where: () => undefined });
    expect(children).toHaveLength(1);
    expect(children[0].content).toBe("hi");
  });

  it("validateWrite seam runs on batch and import, not only single writes", async () => {
    const seen: string[] = [];
    const guard = {
      name: "guard", apiVersion: 1, capabilities: { validateWrite: true }, register() {},
      validateWrite: (data: any, ctx: any) => {
        seen.push(ctx.action);
        return data.title === "blocked" ? { valid: false, errors: { title: "blocked" } } : { valid: true };
      },
    };
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] }), guard],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["create", "update", "batch-update", "import"],
      validator: z.object({ title: z.string().optional(), slug: z.string().optional() }),
    } as any);
    const seed: any = await adapter.insert(posts, { title: "a", slug: "s1" });

    const batch = await resource.request("/batch-update", {
      ...json({ ids: [seed.id], data: { title: "blocked" } }), method: "PATCH",
    });
    expect(batch.status).toBe(422);

    const imp = await resource.request("/import", json({ rows: [{ title: "blocked", slug: "s2" }] }));
    const { results } = await imp.json();
    expect(results.errors).toHaveLength(1);
    expect(seen).toContain("update");
    expect(seen).toContain("create");
  });

  it("batch and import writes sync the search virtual table", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(`CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(title, content);`);
    const app = createApp({
      adapter,
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, queryKey: "posts",
      methods: ["list", "create", "update", "batch-update", "import"],
      validator: z.object({ title: z.string(), slug: z.string().optional(), content: z.string().optional() }),
      search: {
        fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" },
      },
    } as any);
    const seed: any = await adapter.insert(posts, { title: "plain", slug: "s1" });

    const batch = await resource.request("/batch-update", {
      ...json({ ids: [seed.id], data: { title: "batchkeyword" } }), method: "PATCH",
    });
    expect(batch.status).toBe(200);
    const imp = await resource.request("/import", json({ rows: [{ title: "importkeyword", slug: "s2" }] }));
    expect(imp.status).toBe(200);

    const search1 = await resource.request("/?q=batchkeyword");
    expect((await search1.json()).data.length).toBe(1);
    const search2 = await resource.request("/?q=importkeyword");
    expect((await search2.json()).data.length).toBe(1);
  });

  it("sync-downstream audits with source=sync, does not resurrect soft-deleted rows or copy status/version", async () => {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({
      adapter,
      plugins: [cap.plugin],
      audit: { mode: "sync" },
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: { getSubsidiaryIds: () => ["sub-1"] },
      },
    } as any);
    const resource = app.defineResource({
      public: true, name: "categories", table: posts,
      validator: z.object({ title: z.string(), slug: z.string().optional(), status: z.string().optional() }),
      methods: ["sync-downstream"],
      softDelete: "deletedAt",
      versionControl: true,
      workflow,
      audit: true,
    } as any);
    await adapter.insert(posts, { title: "live", slug: "live", tenantId: "parent", status: "confirmed", version: 9 });
    await adapter.insert(posts, {
      title: "gone", slug: "gone", tenantId: "parent",
      deletedAt: new Date().toISOString(),
    });

    const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(1);
    const copied: any[] = await adapter.findMany(posts, {
      where: (c: any, { eq }: any) => eq(c.tenantId, "sub-1"),
    });
    expect(copied).toHaveLength(1);
    expect(copied[0].slug).toBe("live");
    expect(copied[0].status).toBe("draft");
    expect(copied[0].version).not.toBe(9);
    expect(copied[0].deletedAt).toBeNull();
    expect(cap.audit).toHaveLength(1);
    expect(cap.audit[0].metadata.source).toBe("sync");
    expect(cap.audit[0].tenantId).toBe("sub-1");
  });

  it("validateWrite receives the writing tenant (C4 metadata scoping)", async () => {
    const seen: any[] = [];
    const guard = {
      name: "guard", apiVersion: 1, capabilities: { validateWrite: true }, register() {},
      validateWrite: (_data: any, ctx: any) => {
        seen.push(ctx);
        return { valid: true };
      },
    };
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      tenancy: { field: "tenantId", resolve: () => "tenant-a" },
      plugins: [guard],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
    } as any);
    const res = await resource.request("/", json({ title: "x" }));
    expect(res.status).toBe(201);
    expect(seen).toHaveLength(1);
    expect(seen[0].tenantId).toBe("tenant-a");
    expect(seen[0].resource).toBe("posts");
  });
});
