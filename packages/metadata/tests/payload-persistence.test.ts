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
import {
  createDrizzleMetadataDefinitionStore,
  createDrizzleMetadataValueStore,
} from "../src/drizzle.js";
import {
  declareMetadataDefinitionTable,
  declareMetadataTable,
} from "../src/schema/sqlite.js";

const purchaseOrders = sqliteTable("purchase_orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});
const clientOrders = sqliteTable("client_orders", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
});

const seed = [
  {
    id: "md1",
    resource: "purchase_orders",
    name: "warrantyMonths",
    label: "Warranty Months",
    type: "number" as const,
    required: true,
  },
  {
    id: "md2",
    resource: "purchase_orders",
    name: "grade",
    label: "Grade",
    type: "select" as const,
    options: ["a", "b"],
  },
];

const validator = z.object({
  title: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const json = { headers: { "content-type": "application/json" } };

async function memorySetup() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(
    `CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`
  );
  const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });
  const values = createMemoryMetadataValueStore("purchase_orders");
  const app = createApp({
    adapter,
    plugins: [
      createMetadataPlugin({
        public: true,
        tenancy: { mode: "single" },
        definitions: createMemoryMetadataDefinitionStore(),
        values: { purchase_orders: values },
        seed,
      }),
    ],
  });
  const resource = app.defineResource({
    public: true,
    name: "purchase_orders",
    table: purchaseOrders,
    metadata: true,
    methods: ["list", "detail", "create", "update", "batch-create"],
    validator,
  } as any);
  return { api: app.defineApi({ purchase_orders: resource }), values };
}

describe("payload metadata persistence (P1 fix 5)", () => {
  it("create persists, update merges, null removes, metadata-only patch works", async () => {
    const { api } = await memorySetup();
    const created = await api.request("/purchase_orders", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        title: "Warranted",
        metadata: { warrantyMonths: 24, grade: "a" },
      }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as any).data.id;

    // No second call: the payload values are already stored.
    const got = (await (
      await api.request(`/metadata/purchase_orders/${id}`)
    ).json()) as any;
    expect(got.data.values).toEqual({ warrantyMonths: 24, grade: "a" });

    // Update merges supplied keys only.
    const patched = await api.request(`/purchase_orders/${id}`, {
      method: "PATCH",
      ...json,
      body: JSON.stringify({ metadata: { grade: "b" } }),
    });
    expect(patched.status).toBe(200);
    const afterPatch = (await (
      await api.request(`/metadata/purchase_orders/${id}`)
    ).json()) as any;
    expect(afterPatch.data.values).toEqual({ warrantyMonths: 24, grade: "b" });

    // null removes an optional key; removing the required key is 422
    // and leaves the stored values untouched.
    expect(
      (
        await api.request(`/purchase_orders/${id}`, {
          method: "PATCH",
          ...json,
          body: JSON.stringify({ metadata: { grade: null } }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api.request(`/purchase_orders/${id}`, {
          method: "PATCH",
          ...json,
          body: JSON.stringify({ metadata: { warrantyMonths: null } }),
        })
      ).status
    ).toBe(422);
    const final = (await (
      await api.request(`/metadata/purchase_orders/${id}`)
    ).json()) as any;
    expect(final.data.values).toEqual({ warrantyMonths: 24 });
  });

  it("batch-create persists metadata per record", async () => {
    const { api } = await memorySetup();
    const res = await api.request("/purchase_orders/batch-create", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        items: [
          { title: "One", metadata: { warrantyMonths: 12 } },
          { title: "Two", metadata: { warrantyMonths: 36, grade: "b" } },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const rows = ((await res.json()) as any).data;
    expect(rows).toHaveLength(2);
    for (const [row, expected] of [
      [rows[0], { warrantyMonths: 12 }],
      [rows[1], { warrantyMonths: 36, grade: "b" }],
    ] as const) {
      const got = (await (
        await api.request(`/metadata/purchase_orders/${row.id}`)
      ).json()) as any;
      expect(got.data.values).toEqual(expected);
    }
  });

  it("a value store for a resource without metadata: true fails assembly (reverse)", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(
      `CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`
    );
    const app = createApp({
      adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
      plugins: [
        createMetadataPlugin({
          public: true,
          tenancy: { mode: "single" },
          definitions: createMemoryMetadataDefinitionStore(),
          values: {
            purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
          },
        }),
      ],
    });
    const resource = app.defineResource({
      public: true,
      name: "purchase_orders",
      table: purchaseOrders,
      // No metadata: true — the store must not silently enable it.
      validator,
    } as any);
    expect(() => app.defineApi({ purchase_orders: resource })).toThrow(
      /metadata: true is authoritative/
    );
  });

  it("drizzle store: payload metadata commits with the record, failure rolls both back", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(
      `CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`
    );
    await client.execute(
      `CREATE TABLE metadata_definitions (
        id TEXT PRIMARY KEY, resource TEXT NOT NULL, name TEXT NOT NULL,
        label TEXT NOT NULL, type TEXT NOT NULL, options TEXT,
        default_value TEXT, placeholder TEXT, description TEXT,
        required INTEGER, position INTEGER,
        tenant_id TEXT NOT NULL DEFAULT '')`
    );
    // Deliberately no purchase_order_metadatas table yet: the sink
    // fails inside the write transaction and the record rolls back.
    const makeApp = () => {
      const app = createApp({
        adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
        plugins: [
          createMetadataPlugin({
            public: true,
            tenancy: { mode: "single" },
            definitions: createDrizzleMetadataDefinitionStore({
              db,
              table: declareMetadataDefinitionTable(),
            }),
            values: {
              purchase_orders: createDrizzleMetadataValueStore({
                db,
                table: declareMetadataTable("purchase_order_metadatas"),
                resource: "purchase_orders",
              }),
            },
            seed,
          }),
        ],
      });
      const resource = app.defineResource({
        public: true,
        name: "purchase_orders",
        table: purchaseOrders,
        metadata: true,
        validator,
      } as any);
      return app.defineApi({ purchase_orders: resource });
    };

    const failed = await makeApp().request("/purchase_orders", {
      method: "POST",
      ...json,
      body: JSON.stringify({ title: "Doomed", metadata: { warrantyMonths: 24 } }),
    });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const count = await client.execute(`SELECT COUNT(*) AS n FROM purchase_orders`);
    expect(Number(count.rows[0]!.n)).toBe(0);

    await client.execute(
      `CREATE TABLE purchase_order_metadatas (
        id TEXT PRIMARY KEY, record_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT '', "values" TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
    );
    await client.execute(
      `CREATE UNIQUE INDEX purchase_order_metadatas_record_tenant_unique
       ON purchase_order_metadatas (record_id, tenant_id)`
    );
    const api = makeApp();
    const created = await api.request("/purchase_orders", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        title: "Warranted",
        metadata: { warrantyMonths: 24, grade: "a" },
      }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as any).data.id;
    const stored = await client.execute(
      `SELECT "values" FROM purchase_order_metadatas WHERE record_id = ?`,
      [String(id)]
    );
    expect(JSON.parse(String(stored.rows[0]!.values))).toEqual({
      warrantyMonths: 24,
      grade: "a",
    });

    // Update merges through the transaction-bound store.
    const patched = await api.request(`/purchase_orders/${id}`, {
      method: "PATCH",
      ...json,
      body: JSON.stringify({ title: "Renamed", metadata: { grade: "b" } }),
    });
    expect(patched.status).toBe(200);
    const got = (await (
      await api.request(`/metadata/purchase_orders/${id}`)
    ).json()) as any;
    expect(got.data.values).toEqual({ warrantyMonths: 24, grade: "b" });
  });

  it("drizzle store: client-id create enlists the upsert in the driver batch", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(
      `CREATE TABLE client_orders (id TEXT PRIMARY KEY, title TEXT NOT NULL)`
    );
    await client.execute(
      `CREATE TABLE client_order_metadatas (
        id TEXT PRIMARY KEY, record_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT '', "values" TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
    );
    await client.execute(
      `CREATE UNIQUE INDEX client_order_metadatas_record_tenant_unique
       ON client_order_metadatas (record_id, tenant_id)`
    );
    const app = createApp({
      adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
      plugins: [
        createMetadataPlugin({
          public: true,
          tenancy: { mode: "single" },
          definitions: createMemoryMetadataDefinitionStore(),
          values: {
            client_orders: createDrizzleMetadataValueStore({
              db,
              table: declareMetadataTable("client_order_metadatas"),
              resource: "client_orders",
            }),
          },
          seed: seed.map((d) => ({ ...d, resource: "client_orders" })),
        }),
      ],
    });
    const resource = app.defineResource({
      public: true,
      name: "client_orders",
      table: clientOrders,
      metadata: true,
      validator: z.object({
        id: z.string(),
        title: z.string(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    } as any);
    const api = app.defineApi({ client_orders: resource });
    const created = await api.request("/client_orders", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        id: "po-1",
        title: "Batched",
        metadata: { warrantyMonths: 18 },
      }),
    });
    expect(created.status).toBe(201);
    const got = (await (
      await api.request(`/metadata/client_orders/po-1`)
    ).json()) as any;
    expect(got.data.values).toEqual({ warrantyMonths: 18 });
  });
});
