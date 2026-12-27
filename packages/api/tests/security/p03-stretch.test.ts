import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, users } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";

const json = (body: any) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function memoryCache() {
  const store = new Map<string, any>();
  return {
    store,
    get: async (k: string) => store.get(k),
    set: async (k: string, v: any) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
    clear: async (prefix: string) => {
      for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k);
    },
  };
}

describe("P0.3 stretch H9: sync-downstream projection/tenant", () => {
  const setup = async (extra: any = {}, appExtra: any = {}) => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: { getSubsidiaryIds: () => ["sub-1"] },
      },
      ...appExtra,
    } as any);
    const resource = app.defineResource({
      public: true,
      name: "categories",
      table: posts,
      validator: z.object({
        title: z.string(),
        slug: z.string().optional(),
        content: z.string().optional(),
        price: z.number().optional(),
      }),
      methods: ["sync-downstream"],
      ...extra,
    } as any);
    return { adapter, resource };
  };

  it("does not copy hidden or FLAC-masked fields; target tenant is stamped", async () => {
    const { adapter, resource } = await setup({
      hidden: ["content"],
      fields: { price: { read: ["admin"], mask: "***" } },
    });
    await adapter.insert(posts, {
      title: "Master", slug: "master", content: "MASTERSECRET", price: 42, tenantId: "parent",
    });
    const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(res.status).toBe(200);
    const copied: any[] = await adapter.findMany(posts, {
      where: (cols: any, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(copied).toHaveLength(1);
    expect(copied[0].tenantId).toBe("sub-1");
    expect(copied[0].content).toBeNull();
    // Masked value must not be persisted as data either.
    expect(copied[0].price).toBeNull();
    const source: any[] = await adapter.findMany(posts, {
      where: (cols: any, { eq }: any) => eq(cols.tenantId, "parent"),
    });
    expect(source[0].content).toBe("MASTERSECRET");
  });

  it("rejects hidden/tenant matchField instead of targeting by secret", async () => {
    const { adapter, resource } = await setup({ hidden: ["content"] });
    await adapter.insert(posts, { title: "M", slug: "m", content: "s3cret", tenantId: "parent" });
    for (const matchField of ["content", "tenantId", "id", "nonexistent"]) {
      const res = await resource.request("/sync-downstream",
        json({ targetTenantIds: ["sub-1"], matchField }));
      expect(res.status, matchField).toBe(400);
    }
    const copied: any[] = await adapter.findMany(posts, {
      where: (cols: any, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(copied).toHaveLength(0);
  });

  it("requires create access as well as update (units may create)", async () => {
    const { adapter, resource } = await setup(
      { roles: { update: ["admin"], create: ["superadmin"] } },
      { getContext: () => ({ role: "admin" }) },
    );
    await adapter.insert(posts, { title: "M", slug: "m", tenantId: "parent" });
    const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(res.status).toBe(403);
    const copied: any[] = await adapter.findMany(posts, {
      where: (cols: any, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(copied).toHaveLength(0);
  });

  it("bounds recordIds/targetTenantIds", async () => {
    const { resource } = await setup();
    const res = await resource.request("/sync-downstream",
      json({ targetTenantIds: Array.from({ length: 101 }, (_, i) => `sub-${i}`) }));
    expect(res.status).toBe(400);
  });
});

describe("P0.3 stretch H11: cache policy-hash keys, no detail cache", () => {
  it("list cache does not serve FLAC fields after role demotion", async () => {
    const { adapter } = await createTestDb();
    let role = "admin";
    const cache = memoryCache();
    const app = createApp({
      adapter, cache,
      getContext: () => ({ userId: 1, role }),
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["list"],
      validator: z.object({ title: z.string() }),
      fields: { content: { read: ["admin"] } },
      cache: { enabled: true, keyBy: (ctx: any) => `user:${ctx.userId}` },
    } as any);
    await adapter.insert(posts, { title: "T", content: "SECRET" });

    const first = await (await resource.request("/")).json();
    expect(first.data[0].content).toBe("SECRET");
    role = "user";
    const second = await (await resource.request("/")).json();
    expect(second.data[0].content).toBeUndefined();
  });

  it("aggregate cache does not serve denied groupBy after role demotion", async () => {
    const { adapter } = await createTestDb();
    let role = "admin";
    const cache = memoryCache();
    const app = createApp({
      adapter, cache,
      getContext: () => ({ userId: 1, role }),
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["aggregate"],
      validator: z.object({ title: z.string() }),
      fields: { content: { read: ["admin"] } },
      cache: { enabled: true, keyBy: (ctx: any) => `user:${ctx.userId}` },
    } as any);
    await adapter.insert(posts, { title: "T", content: "SECRET" });

    const first = await resource.request("/aggregate?metrics=count&groupBy=content");
    expect(first.status).toBe(200);
    role = "user";
    const second = await resource.request("/aggregate?metrics=count&groupBy=content");
    expect(second.status).toBe(403);
  });

  it("detail/slug responses are not written to the response cache", async () => {
    const { adapter } = await createTestDb();
    const cache = memoryCache();
    const app = createApp({ adapter, cache } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["detail"], slugs: ["slug"],
      validator: z.object({ title: z.string() }),
      cache: { enabled: true, keyBy: () => "u1" },
    } as any);
    const post: any = await adapter.insert(posts, { title: "T", slug: "t-post", content: "c" });
    expect((await resource.request(`/${post.id}`)).status).toBe(200);
    expect((await resource.request("/slug/t-post")).status).toBe(200);
    expect(cache.store.size).toBe(0);
  });

  it("does not cache when tenancy is configured but tenant unresolved", async () => {
    const { adapter } = await createTestDb();
    const cache = memoryCache();
    const app = createApp({
      adapter, cache,
      tenancy: { field: "tenantId", resolve: () => null, enforce: false },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["list"],
      validator: z.object({ title: z.string() }),
      cache: { enabled: true, keyBy: () => "u1" },
    } as any);
    await adapter.insert(posts, { title: "T", tenantId: "org-a" });
    expect((await resource.request("/")).status).toBe(200);
    expect(cache.store.size).toBe(0);
  });
});

describe("P0.3 stretch: batch row-authorize failure is 404, not a 403 oracle", () => {
  it("batch-delete of another owner's row answers like a missing id", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ userId: 1 }) } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-delete"],
      validator: z.object({ title: z.string().optional() }),
      authorize: (ctx: any, _a: string, record?: any) => !record || record.authorId === ctx.userId,
    } as any);
    await adapter.insert(users, { name: "U1", email: "u1@e.com" });
    await adapter.insert(users, { name: "U2", email: "u2@e.com" });
    const theirs: any = await adapter.insert(posts, { title: "Theirs", authorId: 2 });
    const denied = await resource.request("/batch-delete", json({ ids: [theirs.id] }));
    const missing = await resource.request("/batch-delete", json({ ids: [99999] }));
    expect(denied.status).toBe(404);
    expect(missing.status).toBe(404);
    expect((await denied.json()).error.code).toBe((await missing.json()).error.code);
  });

  it("batch-transition of another owner's row answers 404", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ userId: 1 }) } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-transition"],
      validator: z.object({ title: z.string().optional(), status: z.string().optional() }),
      workflow: {
        field: "status", initial: "draft", editableStates: ["draft"],
        transitions: [{ from: "draft", to: "approved", action: "approve" }],
      },
      authorize: (ctx: any, _a: string, record?: any) => !record || record.authorId === ctx.userId,
    } as any);
    await adapter.insert(users, { name: "U1", email: "u1@e.com" });
    await adapter.insert(users, { name: "U2", email: "u2@e.com" });
    const theirs: any = await adapter.insert(posts, { title: "Theirs", authorId: 2, status: "draft" });
    const denied = await resource.request("/batch-transition",
      json({ ids: [theirs.id], action: "approve" }));
    expect(denied.status).toBe(404);
    const row: any = await adapter.findFirst(posts, {
      where: (cols: any, { eq }: any) => eq(cols.id, theirs.id),
    });
    expect(row.status).toBe("draft");
  });
});

describe("P0.3 stretch H10: import result projection + collapsed errors", () => {
  const setup = async (appExtra: any = {}) => {
    const { adapter } = await createTestDb();
    const events: any[] = [];
    const app = createApp({
      adapter,
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })],
      onEvent: (e: any) => { events.push(e); },
      getContext: () => ({ role: "user", tenantId: "org-a" }),
      tenancy: { field: "tenantId", resolve: (_c: any, ctx: any) => ctx.tenantId },
      ...appExtra,
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["import"],
      hidden: ["content"],
      fields: { price: { read: ["admin"] } },
      softDelete: "deletedAt",
      validator: z.object({
        title: z.string(),
        slug: z.string(),
        content: z.string().optional(),
        price: z.number().optional(),
      }),
    } as any);
    return { adapter, resource, events };
  };

  it("projects creates/updates/unchanged and the import event (no hidden/FLAC)", async () => {
    const { adapter, resource, events } = await setup();
    await adapter.insert(posts, {
      title: "Same", slug: "same", content: "OLDSECRET", price: 7, tenantId: "org-a",
    });
    const res = await resource.request("/import", json({
      rows: [
        { title: "New", slug: "new", content: "NEWSECRET", price: 9 },
        { title: "Same", slug: "same", content: "OLDSECRET", price: 7 },
      ],
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body.results)).not.toContain("NEWSECRET");
    expect(JSON.stringify(body.results)).not.toContain("OLDSECRET");
    expect(body.results.creates[0].price).toBeUndefined();
    const importEvent = events.find((e) => e.type === "import");
    expect(importEvent).toBeTruthy();
    expect(JSON.stringify(importEvent)).not.toContain("NEWSECRET");
    expect(JSON.stringify(importEvent)).not.toContain("OLDSECRET");
  });

  it("collapses out-of-scope and trashed matches into one indistinguishable error", async () => {
    const { adapter, resource } = await setup();
    await adapter.insert(posts, { title: "Foreign", slug: "foreign", tenantId: "org-b" });
    await adapter.insert(posts, {
      title: "Trashed", slug: "trashed", tenantId: "org-a",
      deletedAt: new Date().toISOString(),
    });
    const res = await resource.request("/import", json({
      rows: [
        { title: "X", slug: "foreign" },
        { title: "Y", slug: "trashed" },
      ],
    }));
    expect(res.status).toBe(200);
    const { errors } = (await res.json()).results;
    expect(errors).toHaveLength(2);
    expect(errors[0].code).toBe(errors[1].code);
    expect(errors[0].code).not.toBe("IMPORT_OUT_OF_SCOPE");
    expect(errors[0].code).not.toBe("IMPORT_MATCHES_TRASHED");
    expect(errors[0].message).toBe(errors[1].message);
  });

  it("FK resolution error does not echo the probed value", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })] } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["import"],
      relations: { one: [{ name: "author", table: users, foreignKey: "authorId", referenceKey: "id" }] },
      validator: z.object({ title: z.string(), slug: z.string(), authorId: z.number().optional() }),
    } as any);
    const res = await resource.request("/import", json({
      rows: [{ title: "T", slug: "t", author: "probe@example.com" }],
    }));
    const { errors } = (await res.json()).results;
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain("probe@example.com");
  });
});
