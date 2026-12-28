import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../src/store.js";

const orders = sqliteTable("orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});
const roles = sqliteTable("roles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
});
const json = { headers: { "content-type": "application/json" } };

describe("metadata seed (true gaps v3)", () => {
  it("non-metadata write does not wait for seeding; ready resolves; seeds run sequentially", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`);
    await client.execute(`CREATE TABLE roles (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`);
    const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });

    const inner = createMemoryMetadataDefinitionStore();
    let active = 0;
    let maxActive = 0;
    let seedDone = false;
    const slowStore = {
      ...inner,
      async create(scope: any, def: any) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 400));
        active -= 1;
        const out = await inner.create(scope, def);
        if (def.id === "md2") seedDone = true;
        return out;
      },
    };

    const plugin = createMetadataPlugin({
      public: true,
      tenancy: { mode: "single" },
      definitions: slowStore as any,
      values: { orders: createMemoryMetadataValueStore("orders") },
      seed: [
        { id: "md1", resource: "orders", name: "grade", label: "Grade", type: "text" as const },
        { id: "md2", resource: "orders", name: "note", label: "Note", type: "text" as const },
      ],
    });
    const app = createApp({ adapter, strategy: "transaction", plugins: [plugin] } as any);
    const ordersRes = app.defineResource({
      public: true, name: "orders", table: orders, metadata: true,
      methods: ["create"],
      validator: z.object({ title: z.string(), metadata: z.record(z.string(), z.unknown()).optional() }),
    } as any);
    const rolesRes = app.defineResource({
      public: true, name: "roles", table: roles,
      methods: ["create"],
      validator: z.object({ name: z.string() }),
    } as any);
    const api = app.defineApi({ orders: ordersRes, roles: rolesRes });

    // First write is NOT metadata-enabled and runs in a transaction:
    // it must not await the (slow) seed — that was the deadlock.
    const res = await api.request("/roles", {
      method: "POST", ...json, body: JSON.stringify({ name: "admin" }),
    });
    expect(res.status).toBe(201);
    expect(seedDone).toBe(false);

    await plugin.ready;
    expect(seedDone).toBe(true);
    expect(maxActive).toBe(1);

    // Metadata write after seeding validates against seeded definitions.
    const created = await api.request("/orders", {
      method: "POST", ...json,
      body: JSON.stringify({ title: "O1", metadata: { grade: "a" } }),
    });
    expect(created.status).toBe(201);
  });

  it("re-seeding the same definitions is idempotent across instances", async () => {
    const definitions = createMemoryMetadataDefinitionStore();
    const make = () =>
      createMetadataPlugin({
        public: true,
        tenancy: { mode: "single" },
        definitions,
        values: { orders: createMemoryMetadataValueStore("orders") },
        seed: [{ id: "md1", resource: "orders", name: "grade", label: "Grade", type: "text" as const }],
      });
    await make().ready;
    await make().ready;
    const list = await definitions.list({ mode: "single" } as any, "orders");
    expect(list).toHaveLength(1);
  });
});
