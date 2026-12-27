import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { generateOpenApiSpec } from "../../src/http/spec.js";
import { getMethodDefinition } from "../../src/kernel/method-registry.js";
import { createTestDb, posts, users, tags } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";

const json = (body: any) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const validator = z.object({
  title: z.string(),
  slug: z.string().optional(),
  content: z.string().optional(),
});

async function syncSetup(extra: any = {}, appExtra: any = {}) {
  const { adapter } = await createTestDb();
  const app = createApp({
    adapter,
    tenancy: {
      field: "tenantId",
      resolve: () => "parent",
      hierarchy: { getSubsidiaryIds: () => ["sub-1", "sub-2"] },
    },
    ...appExtra,
  } as any);
  const { __sheet, __itemsSheet, ...resourceExtra } = extra;
  const resource = app.defineResource({
    public: true,
    name: "categories",
    table: posts,
    validator,
    methods: ["sync-downstream"],
    ...resourceExtra,
  } as any);
  return { adapter, app, resource };
}

const subRows = (adapter: any, tenantId = "sub-1") =>
  adapter.findMany(posts, { where: (cols: any, { eq }: any) => eq(cols.tenantId, tenantId) });

describe("P0 residuals: sync-downstream opt-in gating", () => {
  it("hierarchy/masterData/inheritFromParent/allowDownstreamSync alone mount nothing", async () => {
    const variants: any[] = [
      {}, // hierarchy only (global config in syncSetup)
      { tenancy: { masterData: true } },
      { tenancy: { inheritFromParent: true } },
      { tenancy: { allowDownstreamSync: true } },
      { tenancy: { masterData: true, allowDownstreamSync: true } },
    ];
    for (const extra of variants) {
      const { adapter, resource } = await syncSetup({ methods: undefined, ...extra });
      await adapter.insert(posts, { title: "M", slug: "m", tenantId: "parent" });
      const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
      expect(res.status, JSON.stringify(extra)).toBe(404);
      expect(await subRows(adapter)).toHaveLength(0);
    }
  });

  it("opt-in mounts the route and documents it in OpenAPI; registry gating is opt-in", async () => {
    const { adapter, resource } = await syncSetup();
    expect(getMethodDefinition("sync-downstream").gating).toBe("opt-in");
    await adapter.insert(posts, { title: "M", slug: "m", tenantId: "parent" });
    const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(1);

    const spec: any = generateOpenApiSpec({ categories: resource });
    const op = spec.paths["/categories/sync-downstream"]?.post;
    expect(op).toBeDefined();
    const props = op.requestBody.content["application/json"].schema.properties;
    expect(Object.keys(props)).toEqual(
      expect.arrayContaining(["targetTenantIds", "recordIds", "strategy", "matchField"])
    );
    expect(op.responses[200]).toBeDefined();
    expect(op.responses[403]).toBeDefined();
  });

  it("fails startup when selected without resolver, with tenancy disabled, or vetoed", async () => {
    const { adapter } = await createTestDb();
    const define = (appExtra: any, extra: any = {}) => () =>
      createApp({ adapter, ...appExtra } as any).defineResource({
        public: true, name: "categories", table: posts, validator,
        methods: ["sync-downstream"], ...extra,
      } as any);

    const tenancy = { field: "tenantId", resolve: () => "parent" };
    // No subsidiary resolver (hierarchy present but parent-only, and absent).
    expect(define({ tenancy: { ...tenancy, hierarchy: { getParentId: () => null } } }))
      .toThrow(/sync-downstream.*subsidiary resolver/s);
    expect(define({ tenancy })).toThrow(/sync-downstream.*subsidiary resolver/s);
    // Tenancy disabled: no global tenancy, resource tenancy:false, skip:true.
    expect(define({})).toThrow(/sync-downstream.*tenancy is disabled/s);
    const withResolver = {
      tenancy: { ...tenancy, hierarchy: { getSubsidiaryIds: () => ["sub-1"] } },
    };
    expect(define(withResolver, { tenancy: false })).toThrow(/tenancy is disabled/);
    expect(define(withResolver, { tenancy: { skip: true } })).toThrow(/tenancy is disabled/);
    // Veto wins even with everything else configured.
    expect(define(withResolver, { tenancy: { allowDownstreamSync: false } }))
      .toThrow(/allowDownstreamSync: false/);
    // The veto alone (method not selected) neither mounts nor throws.
    const { resource } = await syncSetup({
      methods: undefined,
      tenancy: { allowDownstreamSync: false },
    });
    expect((await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }))).status)
      .toBe(404);
  });
});

describe("P0 residuals: sync-downstream per-target authorize", () => {
  it("denied create candidate fails the whole request with no writes", async () => {
    const seen: Array<{ action: string; tenantId?: string; slug?: string }> = [];
    const { adapter, resource } = await syncSetup({
      authorize: (_ctx: any, action: string, record?: any) => {
        seen.push({ action, tenantId: record?.tenantId, slug: record?.slug });
        return !(action === "create" && record?.slug === "blocked");
      },
    });
    await adapter.insert(posts, { title: "A", slug: "allowed", tenantId: "parent" });
    await adapter.insert(posts, { title: "B", slug: "blocked", tenantId: "parent" });
    const res = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(res.status).toBe(403);
    // The allowed sibling was not written either.
    expect(await subRows(adapter)).toHaveLength(0);
    // Dedicated action ran, and create candidates were stamped with the
    // target tenant (not the source tenant).
    expect(seen.some((s) => s.action === "sync-downstream")).toBe(true);
    const creates = seen.filter((s) => s.action === "create" && s.slug !== undefined);
    expect(creates.map((s) => s.slug).sort()).toEqual(["allowed", "blocked"]);
    expect(creates.every((s) => s.tenantId === "sub-1")).toBe(true);
  });

  it("overwrite authorizes the merged candidate and binds expectedVersion", async () => {
    let denyMerged = true;
    const seen: any[] = [];
    const { adapter, resource } = await syncSetup({
      versionControl: true,
      authorize: (_ctx: any, action: string, record?: any) => {
        seen.push({ action, record });
        return !(denyMerged && action === "update" &&
          record?.tenantId === "sub-1" && record?.title === "New");
      },
    });
    await adapter.insert(posts, { title: "New", slug: "m", tenantId: "parent", version: 3 });
    const existing: any = await adapter.insert(posts, {
      title: "Old", slug: "m", tenantId: "sub-1", version: 5,
    });

    const denied = await resource.request("/sync-downstream",
      json({ targetTenantIds: ["sub-1"], strategy: "overwrite" }));
    expect(denied.status).toBe(403);
    let rows = await subRows(adapter);
    expect(rows[0].title).toBe("Old");
    expect(rows[0].version).toBe(5);
    // Merged candidate: existing id/version, incoming title, target tenant.
    const merged = seen.find((s) => s.action === "update" && s.record?.tenantId === "sub-1");
    expect(merged.record.id).toBe(existing.id);
    expect(merged.record.title).toBe("New");
    expect(merged.record.version).toBe(5);

    denyMerged = false;
    const ok = await resource.request("/sync-downstream",
      json({ targetTenantIds: ["sub-1"], strategy: "overwrite" }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).updated).toBe(1);
    rows = await subRows(adapter);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("New");
    // Version advanced from the bound expectedVersion (5 -> 6), not the
    // source row's version.
    expect(rows[0].version).toBe(6);
  });

  it("skip authorizes the existing row; denial writes nothing and leaks nothing", async () => {
    const { adapter, resource } = await syncSetup({
      authorize: (_ctx: any, action: string, record?: any) =>
        !(action === "sync-downstream" && record?.slug === "m"),
    });
    await adapter.insert(posts, { title: "Master", slug: "m", tenantId: "parent" });
    await adapter.insert(posts, { title: "Fresh", slug: "fresh", tenantId: "parent" });
    await adapter.insert(posts, {
      title: "SubSecretTitle", slug: "m", content: "SUBSECRET", tenantId: "sub-1",
    });
    const res = await resource.request("/sync-downstream",
      json({ targetTenantIds: ["sub-1"], strategy: "skip" }));
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(body).not.toContain("SUBSECRET");
    expect(body).not.toContain("SubSecretTitle");
    // Neither the skipped row nor the would-be create changed/was written.
    const rows = await subRows(adapter);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("SubSecretTitle");
  });

  it("dedicated sync-downstream permission is required in addition to create/update", async () => {
    const granted = new Set(["categories.create", "categories.update"]);
    const { adapter, resource } = await syncSetup(
      {
        public: false,
        permissions: {
          "sync-downstream": "categories.sync",
          create: "categories.create",
          update: "categories.update",
        },
      },
      { auth: { can: (_ctx: any, permission: string) => granted.has(permission) } },
    );
    await adapter.insert(posts, { title: "M", slug: "m", tenantId: "parent" });
    const denied = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(denied.status).toBe(403);
    expect(await subRows(adapter)).toHaveLength(0);

    granted.add("categories.sync");
    const ok = await resource.request("/sync-downstream", json({ targetTenantIds: ["sub-1"] }));
    expect(ok.status).toBe(200);
    expect(await subRows(adapter)).toHaveLength(1);
  });
});

// --- Import FK tenant scoping -------------------------------------------

const items = sqliteTable("items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  slug: text("slug"),
  labelId: integer("label_id"),
  tenantId: text("tenant_id"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});
const labels = sqliteTable("labels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
});

async function importSetup(extra: any = {}, appExtra: any = {}) {
  const { adapter, client } = await createTestDb();
  await client.execute(`CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, slug TEXT,
    label_id INTEGER, tenant_id TEXT, created_at TEXT, updated_at TEXT)`);
  await client.execute(`CREATE TABLE IF NOT EXISTS labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`);
  const app = createApp({
    adapter,
    plugins: [createImportPlugin({ imports: [
      defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug",
        ...(extra.__sheet ?? {}) }] }),
      ...(extra.__itemsSheet ? [defineImport({ name: "items-import", sheets: [{ resource: "items", lookupBy: "slug", ...extra.__itemsSheet }] })] : []),
    ] })],
    tenancy: { field: "tenantId", resolve: () => "tenant-a" },
    ...appExtra,
  } as any);
  const resource = app.defineResource({
    public: true,
    name: "posts",
    table: posts,
    methods: ["import"],
    relations: {
      one: [{ name: "author", table: users, foreignKey: "authorId", referenceKey: "id" }],
    },
    validator: z.object({
      title: z.string(),
      slug: z.string(),
      authorId: z.number().optional(),
    }),
    ...extra,
  } as any);
  return { adapter, app, resource };
}

const importRows = (resource: any, rows: any[], dryRun = false) =>
  resource.request("/import", json({ rows, ...(dryRun ? { dryRun: true } : {}) }));

describe("P0 residuals: import FK tenant scoping", () => {
  it("cross-tenant FK by name and by id is rejected; same name resolves own tenant", async () => {
    const { adapter, resource } = await importSetup();
    const aliceA: any = await adapter.insert(users,
      { name: "Alice", email: "alice-a@e.com", tenantId: "tenant-a" });
    await adapter.insert(users, { name: "Alice", email: "alice-b@e.com", tenantId: "tenant-b" });
    const bobB: any = await adapter.insert(users,
      { name: "BobOnlyB", email: "bob-b@e.com", tenantId: "tenant-b" });

    const res = await importRows(resource, [
      { title: "Own", slug: "own", author: "Alice" },
      { title: "CrossName", slug: "cross-name", author: "BobOnlyB" },
      { title: "CrossId", slug: "cross-id", authorId: bobB.id },
    ]);
    expect(res.status).toBe(200);
    const { results } = await res.json();
    expect(results.created).toBe(1);
    expect(results.creates[0].authorId).toBe(aliceA.id);
    expect(results.errors).toHaveLength(2);
    expect(results.errors.map((e: any) => e.code))
      .toEqual(["FK_RESOLUTION_FAILED", "FK_RESOLUTION_FAILED"]);
    // Collapsed: the probed cross-tenant value is never echoed.
    expect(JSON.stringify(results.errors)).not.toContain("BobOnlyB");
    const saved: any[] = await adapter.findMany(posts, { where: () => undefined });
    expect(saved.map((r) => r.slug)).toEqual(["own"]);
    expect(saved[0].tenantId).toBe("tenant-a");
  });

  it("dry-run parity: preview resolves own tenant and rejects cross-tenant, writing nothing", async () => {
    const { adapter, resource } = await importSetup();
    const aliceA: any = await adapter.insert(users,
      { name: "Alice", email: "alice-a@e.com", tenantId: "tenant-a" });
    await adapter.insert(users, { name: "Alice", email: "alice-b@e.com", tenantId: "tenant-b" });
    await adapter.insert(users, { name: "BobOnlyB", email: "bob-b@e.com", tenantId: "tenant-b" });

    const res = await importRows(resource, [
      { title: "Own", slug: "own", author: "Alice" },
      { title: "Cross", slug: "cross", author: "BobOnlyB" },
    ], true);
    const { results } = await res.json();
    expect(results.created).toBe(1);
    expect(results.creates[0].authorId).toBe(aliceA.id);
    expect(results.errors).toHaveLength(1);
    expect(results.errors[0].code).toBe("FK_RESOLUTION_FAILED");
    expect(await adapter.findMany(posts, { where: () => undefined })).toHaveLength(0);
  });

  it("duplicate names within scope are ambiguous; resolution by id still works", async () => {
    const { adapter, resource } = await importSetup();
    const dup1: any = await adapter.insert(users,
      { name: "Dup", email: "dup1@e.com", tenantId: "tenant-a" });
    await adapter.insert(users, { name: "Dup", email: "dup2@e.com", tenantId: "tenant-a" });

    const res = await importRows(resource, [
      { title: "ByName", slug: "by-name", author: "Dup" },
      { title: "ById", slug: "by-id", authorId: dup1.id },
    ]);
    const { results } = await res.json();
    expect(results.created).toBe(1);
    expect(results.creates[0].slug).toBe("by-id");
    expect(results.creates[0].authorId).toBe(dup1.id);
    expect(results.errors).toHaveLength(1);
    expect(results.errors[0].index).toBe(0);
    expect(results.errors[0].code).toBe("FK_RESOLUTION_FAILED");
  });

  it("strict write tenant: a readable parent tenant's row does not resolve", async () => {
    const { adapter, resource } = await importSetup(
      { tenancy: { inheritFromParent: true } },
      {
        tenancy: {
          field: "tenantId",
          resolve: () => "tenant-a",
          hierarchy: { getParentId: () => "parent" },
        },
      },
    );
    await adapter.insert(users, { name: "ParentAuthor", email: "p@e.com", tenantId: "parent" });
    const own: any = await adapter.insert(users,
      { name: "OwnAuthor", email: "o@e.com", tenantId: "tenant-a" });
    const res = await importRows(resource, [
      { title: "P", slug: "p", author: "ParentAuthor" },
      { title: "O", slug: "o", author: "OwnAuthor" },
    ]);
    const { results } = await res.json();
    expect(results.created).toBe(1);
    expect(results.creates[0].authorId).toBe(own.id);
    expect(results.errors).toHaveLength(1);
    expect(results.errors[0].code).toBe("FK_RESOLUTION_FAILED");
  });

  it("global declarations resolve unscoped: relations.one and explicit foreignKeys", async () => {
    // relations.one tenancy: false
    {
      const { adapter, resource } = await importSetup({
        relations: {
          one: [{ name: "author", table: users, foreignKey: "authorId",
                  referenceKey: "id", tenancy: false }],
        },
      });
      const bobB: any = await adapter.insert(users,
        { name: "BobOnlyB", email: "bob-b@e.com", tenantId: "tenant-b" });
      const { results } = await (await importRows(resource, [
        { title: "G", slug: "g", author: "BobOnlyB" },
      ])).json();
      expect(results.created).toBe(1);
      expect(results.creates[0].authorId).toBe(bobB.id);
    }
    // Explicit foreignKeys tenancy: false (target has no tenant column).
    {
      const { adapter, app } = await importSetup({ __itemsSheet: { foreignKeys: {
        labelName: { table: tags, lookupField: "name", targetField: "labelId", tenancy: false },
      } } });
      const tag: any = await adapter.insert(tags, { name: "urgent" });
      const resource = app.defineResource({
        public: true, name: "items", table: items, methods: ["import"],
        validator: z.object({ title: z.string(), slug: z.string(),
                              labelId: z.number().optional() }),
      } as any);
      const { results } = await (await importRows(resource, [
        { title: "I", slug: "i", labelName: "urgent" },
      ])).json();
      expect(results.created).toBe(1);
      expect(results.creates[0].labelId).toBe(tag.id);
    }
    // Explicit config without tenancy inherits global from matching relation.
    {
      const { adapter, resource } = await importSetup({
        __sheet: { foreignKeys: {
          authorName: { table: users, lookupField: "name", targetField: "authorId" },
        } },
        relations: {
          one: [{ name: "author", table: users, foreignKey: "authorId",
                  referenceKey: "id", tenancy: false }],
        },
      });
      const bobB: any = await adapter.insert(users,
        { name: "BobOnlyB", email: "bob-b@e.com", tenantId: "tenant-b" });
      const { results } = await (await importRows(resource, [
        { title: "G", slug: "g", authorName: "BobOnlyB" },
      ])).json();
      expect(results.created).toBe(1);
      expect(results.creates[0].authorId).toBe(bobB.id);
    }
  });

  it("missing tenant column on a non-global target fails closed", async () => {
    const { adapter, app } = await importSetup({ __itemsSheet: { foreignKeys: {
      labelName: { table: labels, lookupField: "name", targetField: "labelId" },
    } } });
    await adapter.insert(labels, { name: "urgent" });
    const resource = app.defineResource({
      public: true, name: "items", table: items, methods: ["import"],
      validator: z.object({ title: z.string(), slug: z.string(),
                            labelId: z.number().optional() }),
    } as any);
    const { results } = await (await importRows(resource, [
      { title: "I", slug: "i", labelName: "urgent" },
    ])).json();
    expect(results.created).toBe(0);
    expect(results.errors).toHaveLength(1);
    expect(results.errors[0].code).toBe("FK_RESOLUTION_FAILED");
    expect(JSON.stringify(results.errors)).not.toContain("urgent");
    expect(await adapter.findMany(items, { where: () => undefined })).toHaveLength(0);
  });

  it("bypassed tenancy resolves unscoped (unchanged)", async () => {
    const { adapter, resource } = await importSetup({}, {
      tenancy: {
        field: "tenantId",
        resolve: () => "tenant-a",
        bypass: () => true,
      },
    });
    const bobB: any = await adapter.insert(users,
      { name: "BobOnlyB", email: "bob-b@e.com", tenantId: "tenant-b" });
    const { results } = await (await importRows(resource, [
      { title: "B", slug: "b", author: "BobOnlyB" },
    ])).json();
    expect(results.created).toBe(1);
    expect(results.creates[0].authorId).toBe(bobB.id);
  });
});
