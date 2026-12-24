import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import { createCustomFieldsPlugin } from "../src/plugin.js";
import { createMemoryCustomFieldDefStore, type CustomFieldDefStore } from "../src/store.js";
import { createDrizzleCustomFieldDefStore } from "../src/drizzle.js";
import { declareCustomFieldTable } from "../src/schema/sqlite.js";

const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});

async function setup() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`);
  await client.execute(`CREATE TABLE custom_fields (
    id TEXT PRIMARY KEY, collection TEXT NOT NULL, name TEXT NOT NULL,
    label TEXT NOT NULL, type TEXT NOT NULL, options TEXT, default_value TEXT,
    placeholder TEXT, description TEXT, required INTEGER, position INTEGER,
    tenant_id TEXT
  )`);
  return { client, db, adapter: createDrizzleAdapter(db, { dialect: "sqlite" }) };
}

const warrantyDef = {
  id: "cf1",
  collection: "posts",
  name: "warrantyMonths",
  label: "Warranty Months",
  type: "number" as const,
  required: true,
};

describe("createCustomFieldsPlugin — stores, routes, validation (Issue #240)", () => {
  it("mode 1+4: memory store CRUD and custom-port compatibility", async () => {
    const store = createMemoryCustomFieldDefStore([warrantyDef]);
    expect(store.list(SYSTEM_TENANT_SCOPE, "posts")).toHaveLength(1);
    const created = store.create({ ...warrantyDef, id: "cf2", name: "serial", label: "Serial", required: false });
    expect((created as any).id).toBe("cf2");
    expect(store.get("cf1", SYSTEM_TENANT_SCOPE)).toBeDefined();
    expect(store.update("cf1", { label: "Warranty" }, SYSTEM_TENANT_SCOPE)).toBeDefined();
    expect(store.delete("cf2", SYSTEM_TENANT_SCOPE)).toBe(true);
    store.clear(SYSTEM_TENANT_SCOPE);
    expect(store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(0);

    // mode 4: any object with the port shape works
    const custom: CustomFieldDefStore = createMemoryCustomFieldDefStore();
    expect(await custom.list(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
  });

  it("mode 2+3: drizzle store over declared schema and a bring-your-own table", async () => {
    const { db, client } = await setup();
    const store = createDrizzleCustomFieldDefStore({ db, table: declareCustomFieldTable() });
    await store.create(warrantyDef);
    expect(await store.list(SYSTEM_TENANT_SCOPE, "posts")).toHaveLength(1);
    expect(await store.get("cf1", SYSTEM_TENANT_SCOPE)).toBeDefined();
    await store.delete("cf1", SYSTEM_TENANT_SCOPE);
    expect(await store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(0);

    const byo = createDrizzleCustomFieldDefStore({ db, table: declareCustomFieldTable("custom_fields") });
    await byo.create({ ...warrantyDef, id: "cf9" });
    expect(await byo.get("cf9", SYSTEM_TENANT_SCOPE)).toBeDefined();
    await client.close();
  });

  it("validates create/update payloads through the kernel write seam", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [createCustomFieldsPlugin({ public: true, tenancy: { mode: "single" }, store: createMemoryCustomFieldDefStore(), definitions: [warrantyDef] })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), warrantyMonths: z.number().optional() }),
    });

    // create missing the required custom field → 422
    const bad = await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "No warranty" }),
    });
    expect(bad.status).toBe(422);

    // create with the field → 201
    const good = await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Warranted", warrantyMonths: 24 }),
    });
    expect(good.status).toBe(201);

    // partial update without the field → allowed (only provided keys checked)
    const created = await good.json();
    const patch = await postsResource.request(`/${(created as any).data.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Renamed" }),
    });
    expect(patch.status).toBe(200);
  });

  it("serves the /custom-fields admin routes and guards them", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [createCustomFieldsPlugin({ public: true, tenancy: { mode: "single" }, store: createMemoryCustomFieldDefStore(), authorize: async () => true })],
    });
    const api = app.defineApi({});

    const create = await api.request("/custom-fields", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(warrantyDef),
    });
    expect(create.status).toBe(201);
    expect(((await (await api.request("/custom-fields")).json()) as any).data).toHaveLength(1);
    expect((await api.request("/custom-fields/cf1")).status).toBe(200);
    const validate = await api.request("/custom-fields/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ collection: "posts", values: {} }),
    });
    expect(validate.status).toBe(200);
    expect(((await validate.json()) as any).valid).toBe(false);

    const denyApp = createApp({
      adapter,
      plugins: [createCustomFieldsPlugin({ public: true, tenancy: { mode: "single" }, store: createMemoryCustomFieldDefStore(), authorize: async () => false })],
    });
    const denyApi = denyApp.defineApi({});
    expect((await denyApi.request("/custom-fields")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    const api = app.defineApi({});
    expect((await api.request("/custom-fields")).status).toBe(404);
  });
});
