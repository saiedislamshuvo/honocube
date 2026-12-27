import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, users } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";

/**
 * Phase 6 (epic #384): single POST /import route (dryRun preview, modes,
 * duplicate keys, partial report) and soft-delete restore with trash
 * visibility gated by the restore permission.
 */

const json = (body: any) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("single import route (epic #384 phase 6)", () => {
  const validator = z.object({ title: z.string(), slug: z.string().optional() });

  it("dryRun reports without writing, hooks, audit, or naming-series consumption", async () => {
    const { adapter } = await createTestDb();
    const auditEntries: any[] = [];
    let hookCalls = 0;
    const app = createApp({
      adapter,
      plugins: [
        createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "title" }] })] }),
        { name: "capture", apiVersion: 1, capabilities: { auditSink: true }, register() {}, auditSink: (e: any) => auditEntries.push(e) },
      ],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, validator,
      methods: ["list", "create", "import"],
      namingSeries: { field: "slug", pattern: "IMP-{#####}" },
      audit: true,
      hooks: {
        beforeImport: () => { hookCalls++; },
        afterImport: () => { hookCalls++; },
        beforeCreate: () => { hookCalls++; },
      },
    } as any);

    const preview = await resource.request("/import", json({
      rows: [{ title: "Preview Row" }], dryRun: true,
    }));
    expect(preview.status).toBe(200);
    const previewJson = await preview.json();
    expect(previewJson.results.created).toBe(1);
    expect(previewJson.results.errors).toEqual([]);
    expect(hookCalls).toBe(0);
    expect(auditEntries).toEqual([]);
    expect((await (await resource.request("/")).json()).data).toEqual([]);

    // The real import gets the first series number: dryRun consumed none.
    const exec = await resource.request("/import", json({ rows: [{ title: "Preview Row" }] }));
    expect(exec.status).toBe(200);
    const list = await (await resource.request("/")).json();
    expect(list.data[0].slug).toBe("IMP-00001");
  });

  it("enforces server-configured modes and reports per-row mode errors", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug", modes: ["upsert", "create-only", "update-only"] }] })] })] });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, validator,
      methods: ["list", "create", "import"],
    } as any);
    await resource.request("/", json({ title: "Existing", slug: "existing" }));

    const createOnly = await (await resource.request("/import", json({
      mode: "create-only",
      rows: [
        { title: "Existing v2", slug: "existing" },
        { title: "Brand New", slug: "brand-new" },
      ],
    }))).json();
    expect(createOnly.results.created).toBe(1);
    expect(createOnly.results.errors).toHaveLength(1);
    expect(createOnly.results.errors[0]).toMatchObject({ index: 0, code: "IMPORT_ALREADY_EXISTS" });

    const updateOnly = await (await resource.request("/import", json({
      mode: "update-only",
      rows: [
        { title: "Existing v3", slug: "existing" },
        { title: "Ghost", slug: "ghost" },
      ],
    }))).json();
    expect(updateOnly.results.updated).toBe(1);
    expect(updateOnly.results.errors[0]).toMatchObject({ index: 1, code: "IMPORT_NOT_FOUND" });
  });

  it("rejects a mode the server did not allow (default: upsert only)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })] });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, validator,
      methods: ["import"],
    } as any);

    const res = await resource.request("/import", json({
      mode: "create-only", rows: [{ title: "X", slug: "x" }],
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("IMPORT_MODE_NOT_ALLOWED");

    // Bare-array payloads (the old preview/execute shape) are refused.
    const bare = await resource.request("/import", json([{ title: "X", slug: "x" }]));
    expect(bare.status).toBe(400);
  });

  it("duplicate lookup keys in one payload are row errors; first row wins", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })] });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, validator,
      methods: ["list", "import"],
    } as any);

    const res = await (await resource.request("/import", json({
      rows: [
        { title: "First", slug: "dup" },
        { title: "Second", slug: "dup" },
        { title: "Other", slug: "other" },
      ],
    }))).json();
    expect(res.results.created).toBe(2);
    expect(res.results.errors).toHaveLength(1);
    expect(res.results.errors[0]).toMatchObject({ index: 1, code: "DUPLICATE_IMPORT_KEY" });
    const list = await (await resource.request("/")).json();
    expect(list.data.map((r: any) => r.title).sort()).toEqual(["First", "Other"]);
  });

  it("import opted in without the import plugin fails at defineApi startup", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, validator,
      methods: ["list", "import"],
    } as any);
    expect(() => app.defineApi({ posts: resource })).toThrow(/no import plugin is installed/);
  });
});

describe("soft-delete restore (epic #384 phase 6)", () => {
  const validator = z.object({ name: z.string(), email: z.string() });

  function setup(roleRef: { role: string }, auditEntries: any[] = []) {
    return createTestDb().then(({ adapter }) => {
      const app = createApp({
        adapter,
        getContext: () => ({ role: roleRef.role }),
        plugins: [
          { name: "capture", apiVersion: 1, capabilities: { auditSink: true }, register() {}, auditSink: (e: any) => auditEntries.push(e) },
        ],
      } as any);
      const resource = app.defineResource({
        name: "users", table: users, validator,
        methods: ["list", "detail", "create", "delete", "restore"],
        softDelete: "deletedAt",
        roles: {
          list: ["viewer", "admin"], detail: ["viewer", "admin"],
          create: ["admin"], delete: ["admin"], restore: ["admin"],
        },
        audit: true,
      } as any);
      return { adapter, app, resource };
    });
  }

  it("restores a trashed record; trash visibility needs restore permission", async () => {
    const roleRef = { role: "admin" };
    const auditEntries: any[] = [];
    const { resource } = await setup(roleRef, auditEntries);

    const created = await (await resource.request("/", json({
      name: "Ayesha", email: "ayesha@example.com",
    }))).json();
    const id = created.data.id;
    expect((await resource.request(`/${id}`, { method: "DELETE" })).status).toBe(200);

    // Hidden from ordinary reads.
    expect((await resource.request(`/${id}`)).status).toBe(404);
    expect((await (await resource.request("/")).json()).data).toEqual([]);

    // Viewer (no restore role): trashed stays hidden even when asked.
    roleRef.role = "viewer";
    expect((await (await resource.request("/?trashed=true")).json()).data).toEqual([]);
    expect((await resource.request(`/${id}?trashed=true`)).status).toBe(404);
    expect((await resource.request(`/${id}/restore`, { method: "POST" })).status).toBe(403);

    // Admin sees the trash bin and the trashed detail.
    roleRef.role = "admin";
    const trash = await (await resource.request("/?trashed=true")).json();
    expect(trash.data.map((r: any) => r.id)).toEqual([id]);
    expect((await resource.request(`/${id}?trashed=true`)).status).toBe(200);

    const restored = await resource.request(`/${id}/restore`, { method: "POST" });
    expect(restored.status).toBe(200);
    expect((await restored.json()).data.deletedAt).toBeNull();
    expect((await resource.request(`/${id}`)).status).toBe(200);
    expect(auditEntries.some((e) => e.action === "restore" && String(e.recordId) === String(id))).toBe(true);

    // Restoring a live record is a 404, not a no-op success.
    expect((await resource.request(`/${id}/restore`, { method: "POST" })).status).toBe(404);
  });

  it("unique value reused while trashed answers 409 UNIQUE_CONFLICT", async () => {
    // Partial unique index (live rows only) — the setup where a value can
    // legitimately be reused while its first owner is trashed.
    const { adapter, client } = await createTestDb();
    await client.execute(`CREATE TABLE items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL,
      deleted_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    )`);
    await client.execute(
      `CREATE UNIQUE INDEX items_sku_live ON items (sku) WHERE deleted_at IS NULL`
    );
    const items = sqliteTable("items", {
      id: integer("id").primaryKey({ autoIncrement: true }),
      sku: text("sku").notNull(),
      deletedAt: text("deleted_at"),
      createdAt: text("created_at"),
      updatedAt: text("updated_at"),
    });
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true, name: "items", table: items,
      validator: z.object({ sku: z.string() }),
      methods: ["list", "detail", "create", "delete", "restore"],
      softDelete: "deletedAt",
      uniqueFields: ["sku"],
    } as any);

    const first = await (await resource.request("/", json({ sku: "SKU-1" }))).json();
    await resource.request(`/${first.data.id}`, { method: "DELETE" });
    const second = await resource.request("/", json({ sku: "SKU-1" }));
    expect(second.status).toBe(201);

    const res = await resource.request(`/${first.data.id}/restore`, { method: "POST" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("UNIQUE_CONFLICT");
    expect(body.error.details.field).toBe("sku");
  });

  it("restore mounts nothing without softDelete configured", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      methods: ["list", "detail", "create", "delete", "restore"],
    } as any);
    const created = await (await resource.request("/", json({ title: "x" }))).json();
    await resource.request(`/${created.data.id}`, { method: "DELETE" });
    expect((await resource.request(`/${created.data.id}/restore`, { method: "POST" })).status).toBe(404);
    expect(resource.routes.some((r: any) => r.path.includes("restore"))).toBe(false);
  });
});
