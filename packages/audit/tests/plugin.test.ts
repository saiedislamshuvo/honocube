import { describe, it, expect } from "vitest";
import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { z } from "zod";
import { createApp } from "@honocube/api";
import { createAuditPlugin } from "../src/plugin.js";
import { createMemoryAuditLogStore } from "../src/store.js";
import { createDrizzleAuditLogStore } from "../src/drizzle.js";
import { declareAuditTable } from "../src/schema/sqlite.js";
import { createTestDb, posts } from "./fixtures.js";

describe("createAuditPlugin — kernel seam + admin routes (Issue #236)", () => {
  it("receives mutation entries from the kernel with diffs and timestamps", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();

    const app = createApp<{ Bindings: Record<string, unknown> }, { userId: number }>({
      adapter,
      getContext: () => ({ userId: 42 }),
      audit: { mode: "sync" },
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })],
    });

    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({
        title: z.string().optional(),
        content: z.string().optional(),
        price: z.number().optional(),
      }),
    });

    const createRes = await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello", content: "World", price: 10 }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();

    const patchRes = await postsResource.request(`/${created.data.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ price: 25 }),
    });
    expect(patchRes.status).toBe(200);

    const entries = await store.getEntries(SYSTEM_TENANT_SCOPE);
    expect(entries.length).toBe(2);
    const createEntry = entries.find((e) => e.action === "create")!;
    expect(createEntry.actorId).toBe(42);
    expect(createEntry.resource).toBe("posts");
    const updateEntry = entries.find((e) => e.action === "update")!;
    expect(updateEntry.diff).toEqual([{ field: "price", from: 10, to: 25 }]);
  });

  it("persists entries through the drizzle store against the declared schema", async () => {
    const { adapter, db, client } = await createTestDb();
    await client.execute(`CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, actor_id TEXT, impersonator_id TEXT, source TEXT, tenant_id TEXT,
      diff TEXT, old_data TEXT, new_data TEXT, metadata TEXT, ip TEXT,
      user_agent TEXT, timestamp TEXT NOT NULL
    )`);
    const table = declareAuditTable();
    const store = createDrizzleAuditLogStore({ db, table });

    const app = createApp({
      adapter,
      audit: { mode: "sync" },
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });

    await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Persisted" }),
    });

    const rows = await store.getEntries(SYSTEM_TENANT_SCOPE);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("create");
  });

  it("serves the /audit-logs admin routes from the store", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();
    const app = createApp({
      adapter,
      audit: { mode: "sync" },
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });
    const api = app.defineApi({ posts: postsResource });

    await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Logged" }),
    });

    const list = await api.request("/audit-logs");
    expect(list.status).toBe(200);
    const listJson = await list.json();
    expect(listJson.data.length).toBe(1);

    const trail = await api.request(`/audit-logs/resource/posts/${listJson.data[0].recordId}`);
    expect(trail.status).toBe(200);
    expect(((await trail.json()) as any).data.length).toBe(1);

    const one = await api.request(`/audit-logs/${listJson.data[0].id}`);
    expect(one.status).toBe(200);

    const manual = await api.request("/audit-logs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource: "orders", recordId: "77", action: "update" }),
    });
    expect(manual.status).toBe(201);

    const cleared = await api.request("/audit-logs/clear", { method: "POST" });
    expect(cleared.status).toBe(200);
    expect(store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
  });

  it("guards every route with the plugin authorize hook (incl. injection and clearing)", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();
    const app = createApp({
      adapter,
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" }, authorize: async () => false })],
    });
    const api = app.defineApi({});

    for (const [path, init] of [
      ["/audit-logs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "create" }) }],
      ["/audit-logs/clear", { method: "POST" }],
      ["/audit-logs", { method: "GET" }],
    ] as const) {
      const res = await api.request(path, init as any);
      expect(res.status, `${path} must be guarded`).toBe(403);
    }

    const allowApp = createApp({
      adapter,
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" }, authorize: async () => true })],
    });
    const allowApi = allowApp.defineApi({});
    expect((await allowApi.request("/audit-logs")).status).toBe(200);

    const openApp = createApp({ adapter, plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })] });
    const openApi = openApp.defineApi({});
    expect((await openApi.request("/audit-logs")).status).toBe(200);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const api = app.defineApi({});
    const res = await api.request("/audit-logs");
    expect(res.status).toBe(404);
  });
});
