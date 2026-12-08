import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "@honocube/api";
import { z } from "zod";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createDrizzleAdapter } from "@honocube/api";
import { createDrizzleImportJobStore } from "../src/drizzle.js";
import { declareImportJobTable } from "../src/schema/sqlite.js";
import { createImportFeature } from "../src/feature.js";

const posts = sqliteTable("posts", { id: integer("id").primaryKey({ autoIncrement: true }), title: text("title"), slug: text("slug") });

describe("Drizzle import job persistence (issue #354)", () => {
  it("retains running and completed chunk state across store instances", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute("CREATE TABLE import_jobs (id TEXT PRIMARY KEY, collection TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', total_rows INTEGER NOT NULL DEFAULT 0, processed_rows INTEGER NOT NULL DEFAULT 0, creates INTEGER NOT NULL DEFAULT 0, updates INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, error TEXT, tenant_id TEXT, created_at TEXT NOT NULL, updated_at TEXT)");
    await client.execute("CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, slug TEXT)");
    const jobs = createDrizzleImportJobStore({ db, table: declareImportJobTable() });
    const app = createApp({
      adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
      features: [createImportFeature({ jobStore: jobs })],
    });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), slug: z.string().optional() }),
      methods: ["list", "import-preview", "import-execute"],
      import: { lookupBy: "slug" },
    });
    const api = app.defineApi({ posts: resource });
    const response = await api.request("/import-jobs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ collection: "posts", rows: [{ title: "A", slug: "a" }, { title: "B", slug: "b" }], chunkSize: 1 }),
    });
    expect(response.status).toBe(201);
    const created: any = await response.json();
    expect(created.data.id).toBeTruthy();
    const restored = createDrizzleImportJobStore({ db, table: declareImportJobTable() });
    expect((await restored.get(created.data.id))?.status).toBe("completed");
    expect((await restored.get(created.data.id))?.creates).toBe(2);
    expect((await restored.get(created.data.id))?.processedRows).toBe(2);
    expect(await restored.list({ status: "completed", collection: "posts" })).toHaveLength(1);
    expect(await restored.delete(created.data.id)).toBe(true);
    expect(await restored.get(created.data.id)).toBeUndefined();
  });
});
