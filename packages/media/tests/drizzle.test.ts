import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "@honocube/api";
import { createDrizzleMediaAssetStore } from "../src/drizzle.js";
import { declareMediaAssetTable } from "../src/schema/sqlite.js";
import { createMediaPlugin } from "../src/plugin.js";

describe("Drizzle media store (issue #353)", () => {
  it("persists asset metadata and generated ids across stores and plugin routes", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE media_assets (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL, path TEXT, storage_key TEXT, is_private INTEGER NOT NULL DEFAULT 0, checksum TEXT, record_id TEXT, collection TEXT, tenant_id TEXT, created_at TEXT, updated_at TEXT)`);
    const table = declareMediaAssetTable();
    const store = createDrizzleMediaAssetStore({ db, table });
    const app = createApp({ adapter: {} as any, getContext: () => ({ tenantId: "tenant-a" }), plugins: [createMediaPlugin({ public: true, store })] } as any);
    const api = app.defineApi({});
    const created = await api.request("/media", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "media-1", filename: "a.jpg", mimeType: "image/jpeg", size: 5, url: "/a.jpg", collection: "products", recordId: 3 }),
    });
    expect(created.status).toBe(201);
    expect((await (await api.request("/media/media-1")).json() as any).data.recordId).toBe("3");
    expect(await store.list(tenantScope("tenant-a"), { collection: "products" })).toHaveLength(1);
    expect((await store.update("media-1", { checksum: "abc", size: 8 }, tenantScope("tenant-a")))?.size).toBe(8);
    const restored = createDrizzleMediaAssetStore({ db, table });
    expect((await restored.get("media-1", tenantScope("tenant-a")))?.checksum).toBe("abc");
    expect(await restored.delete("media-1", tenantScope("tenant-a"))).toBe(true);
    expect(await restored.get("media-1", tenantScope("tenant-a"))).toBeUndefined();
  });

  it("honors legacy numeric record filters after serialization", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE media_assets (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL, path TEXT, storage_key TEXT, is_private INTEGER NOT NULL DEFAULT 0, checksum TEXT, record_id TEXT, collection TEXT, tenant_id TEXT, created_at TEXT, updated_at TEXT)`);
    const store = createDrizzleMediaAssetStore({ db, table: declareMediaAssetTable() });
    await store.create({ id: "a", filename: "a", mimeType: "text", size: 1, url: "/a", recordId: 50 });
    expect(await store.list(SYSTEM_TENANT_SCOPE, { recordId: 50 })).toHaveLength(1);
  });
});
