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

const purchaseOrders = sqliteTable("purchase_orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});

async function setup() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(
    `CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`
  );
  return { client, db, adapter: createDrizzleAdapter(db, { dialect: "sqlite" }) };
}

const warrantyDef = {
  id: "md1",
  resource: "purchase_orders",
  name: "warrantyMonths",
  label: "Warranty Months",
  type: "number" as const,
  required: true,
};

function memoryPlugin(extra: Record<string, unknown> = {}) {
  return createMetadataPlugin({
    public: true,
    tenancy: { mode: "single" },
    definitions: createMemoryMetadataDefinitionStore(),
    values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
    ...extra,
  } as any);
}

describe("createMetadataPlugin — gating, routes, validation", () => {
  it("stores are explicit: missing definitions/values fails at construction", () => {
    expect(() => createMetadataPlugin({} as any)).toThrow(/definitions store is required/);
    expect(() =>
      createMetadataPlugin({ definitions: createMemoryMetadataDefinitionStore() } as any)
    ).toThrow(/values is required/);
  });

  it("metadata: true without the plugin fails app assembly", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      public: true,
      name: "purchase_orders",
      table: purchaseOrders,
      metadata: true,
      validator: z.object({ title: z.string() }),
    } as any);
    expect(() => app.defineApi({ purchase_orders: resource })).toThrow(
      /metadata: true but no metadata plugin/
    );
  });

  it("metadata: true without a value store for that resource fails registration", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [
        createMetadataPlugin({
          public: true,
          tenancy: { mode: "single" },
          definitions: createMemoryMetadataDefinitionStore(),
          values: { invoices: createMemoryMetadataValueStore("invoices") },
        }),
      ],
    });
    const resource = app.defineResource({
      public: true,
      name: "purchase_orders",
      table: purchaseOrders,
      metadata: true,
      validator: z.object({ title: z.string() }),
    } as any);
    expect(() => app.defineApi({ purchase_orders: resource })).toThrow(
      /no metadata value store is registered/
    );
  });

  it("validates payload metadata through the kernel write seam", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [memoryPlugin({ seed: [warrantyDef] })],
    });
    const resource = app.defineResource({
      public: true,
      name: "purchase_orders",
      table: purchaseOrders,
      metadata: true,
      validator: z.object({
        title: z.string(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    } as any);
    const api = app.defineApi({ purchase_orders: resource });
    const post = (body: unknown) =>
      api.request("/purchase_orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // Create without required metadata -> 422.
    expect((await post({ title: "No warranty" })).status).toBe(422);
    // Create with invalid metadata value -> 422.
    expect(
      (await post({ title: "Bad", metadata: { warrantyMonths: "abc" } })).status
    ).toBe(422);
    // Create with valid metadata -> 201.
    const good = await post({ title: "Warranted", metadata: { warrantyMonths: 24 } });
    expect(good.status).toBe(201);
    const created = (await good.json()) as any;
    // Partial update without metadata -> allowed.
    const patch = await api.request(`/purchase_orders/${created.data.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Renamed" }),
    });
    expect(patch.status).toBe(200);
  });

  it("serves definition + value routes and guards them", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter, plugins: [memoryPlugin({ authorize: async () => true, authorizeDefinitions: async () => true })] });
    const api = app.defineApi({});
    const json = { headers: { "content-type": "application/json" } };

    const create = await api.request("/metadata/definitions", {
      method: "POST",
      ...json,
      body: JSON.stringify(warrantyDef),
    });
    expect(create.status).toBe(201);
    expect(
      ((await (await api.request("/metadata/definitions?resource=purchase_orders")).json()) as any)
        .data
    ).toHaveLength(1);
    expect((await api.request("/metadata/definitions/md1")).status).toBe(200);

    // Invalid definition -> 422 typed errors.
    const badDef = await api.request("/metadata/definitions", {
      method: "POST",
      ...json,
      body: JSON.stringify({ ...warrantyDef, id: "md2", name: "bad name" }),
    });
    expect(badDef.status).toBe(422);
    expect(((await badDef.json()) as any).code).toBe("METADATA_VALIDATION");

    // Values: set / get / patch / delete.
    const set = await api.request("/metadata/purchase_orders/7", {
      method: "PUT",
      ...json,
      body: JSON.stringify({ values: { warrantyMonths: 12 } }),
    });
    expect(set.status).toBe(200);
    const got = (await (await api.request("/metadata/purchase_orders/7")).json()) as any;
    expect(got.data.values).toEqual({ warrantyMonths: 12 });
    const patched = await api.request("/metadata/purchase_orders/7", {
      method: "PATCH",
      ...json,
      body: JSON.stringify({ values: { warrantyMonths: 36 } }),
    });
    expect(((await patched.json()) as any).data.values.warrantyMonths).toBe(36);
    // Invalid value -> 422; unknown field -> 422.
    expect(
      (
        await api.request("/metadata/purchase_orders/7", {
          method: "PUT",
          ...json,
          body: JSON.stringify({ values: { warrantyMonths: "x" } }),
        })
      ).status
    ).toBe(422);
    expect(
      (
        await api.request("/metadata/purchase_orders/7", {
          method: "PUT",
          ...json,
          body: JSON.stringify({ values: { warrantyMonths: 1, nope: 2 } }),
        })
      ).status
    ).toBe(422);
    // Resource with no value store -> 404 not-enabled.
    expect((await api.request("/metadata/invoices/7")).status).toBe(404);
    expect(
      (await api.request("/metadata/purchase_orders/7", { method: "DELETE" })).status
    ).toBe(200);

    const validate = await api.request("/metadata/validate", {
      method: "POST",
      ...json,
      body: JSON.stringify({ resource: "purchase_orders", values: {} }),
    });
    expect(validate.status).toBe(200);
    expect(((await validate.json()) as any).valid).toBe(false);

    const denyApp = createApp({
      adapter,
      plugins: [memoryPlugin({ authorize: async () => false })],
    });
    const denyApi = denyApp.defineApi({});
    expect((await denyApi.request("/metadata/definitions")).status).toBe(403);
    expect((await denyApi.request("/metadata/purchase_orders/7")).status).toBe(403);
    // No authorizeDefinitions: definition writes deny even though
    // this plugin is public for the tenant-facing routes.
    expect(
      (
        await denyApi.request("/metadata/definitions", {
          method: "POST",
          ...json,
          body: JSON.stringify(warrantyDef),
        })
      ).status
    ).toBe(403);
  });

  it("registers nothing when no plugin is passed", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    const api = app.defineApi({});
    expect((await api.request("/metadata/definitions")).status).toBe(404);
  });
});

describe("createMetadataPlugin — definition authorization split", () => {
  it("public opens values, never definition writes; hooks must be functions", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [memoryPlugin({ seed: [warrantyDef] })],
    });
    const api = app.defineApi({});
    const json = { headers: { "content-type": "application/json" } };
    // Tenant-facing routes are public...
    expect((await api.request("/metadata/definitions")).status).toBe(200);
    expect(
      (
        await api.request("/metadata/purchase_orders/7", {
          method: "PUT",
          ...json,
          body: JSON.stringify({ values: { warrantyMonths: 12 } }),
        })
      ).status
    ).toBe(200);
    // ...but the shared shape is not redefinable without the
    // operator hook, by any verb.
    for (const [method, path] of [
      ["POST", "/metadata/definitions"],
      ["PUT", "/metadata/definitions/md1"],
      ["DELETE", "/metadata/definitions/md1"],
    ] as const) {
      expect(
        (
          await api.request(path, {
            method,
            ...json,
            body: JSON.stringify(warrantyDef),
          })
        ).status
      ).toBe(403);
    }
    expect(() => memoryPlugin({ authorizeDefinitions: true })).toThrow(
      /authorizeDefinitions must be a function/
    );
  });
});

describe("createMetadataPlugin — bulk values for list pages", () => {
  it("GET /metadata/:resource?recordIds= returns effective values by id, bounded", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      plugins: [memoryPlugin({ seed: [warrantyDef] })],
    });
    const api = app.defineApi({});
    const json = { headers: { "content-type": "application/json" } };
    await api.request("/metadata/purchase_orders/7", {
      method: "PUT", ...json,
      body: JSON.stringify({ values: { warrantyMonths: 12 } }),
    });
    await api.request("/metadata/purchase_orders/8", {
      method: "PUT", ...json,
      body: JSON.stringify({ values: { warrantyMonths: 24 } }),
    });

    const res = await api.request("/metadata/purchase_orders?recordIds=7,8,9");
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data).toEqual({
      "7": { warrantyMonths: 12 },
      "8": { warrantyMonths: 24 },
      "9": {},
    });

    expect((await api.request("/metadata/purchase_orders")).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => i + 1).join(",");
    expect(
      (await api.request(`/metadata/purchase_orders?recordIds=${many}`)).status
    ).toBe(400);
    expect(
      (await api.request("/metadata/unknown_resource?recordIds=1")).status
    ).toBe(404);
  });

  it("per-record values need the record's own permission (detail read, update write)", async () => {
    const { adapter, client } = await setup();
    await client.execute(
      "INSERT INTO purchase_orders (id, title) VALUES (1, 'Mine'), (2, 'Locked')"
    );
    let role = "viewer";
    const app = createApp({
      adapter,
      getContext: () => ({ role }),
      plugins: [
        memoryPlugin({
          seed: [warrantyDef],
          // Plugin gate passes for everyone: the record policy below
          // is what must decide value access.
          authorize: async () => true,
        }),
      ],
    } as any);
    const resource = app.defineResource({
      name: "purchase_orders",
      table: purchaseOrders,
      metadata: true,
      validator: z.object({
        title: z.string(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
      roles: {
        detail: ["viewer", "editor"],
        update: ["editor"],
        create: ["editor"],
      },
      // Row-level: record 2 is locked even for editors.
      authorize: async (_ctx: any, action: string, record: any) =>
        !(action === "update" && record?.id === 2),
    } as any);
    const api = app.defineApi({ purchase_orders: resource });
    const json = { headers: { "content-type": "application/json" } };
    const put = (id: number) =>
      api.request(`/metadata/purchase_orders/${id}`, {
        method: "PUT", ...json,
        body: JSON.stringify({ values: { warrantyMonths: 12 } }),
      });

    // Viewer: detail allowed, update denied — values read, not write.
    expect((await api.request("/metadata/purchase_orders/1")).status).toBe(200);
    expect((await put(1)).status).toBe(403);
    expect(
      (await api.request("/metadata/purchase_orders/1", { method: "DELETE" })).status
    ).toBe(403);
    // Preload denial is identical for a missing id (no existence leak).
    expect((await put(999)).status).toBe(403);

    // Editor: write allowed on own record, row-locked record 404s,
    // missing record 404s.
    role = "editor";
    expect((await put(1)).status).toBe(200);
    expect((await put(2)).status).toBe(404);
    expect((await put(999)).status).toBe(404);
    expect((await api.request("/metadata/purchase_orders/999")).status).toBe(404);
    expect(
      (await api.request("/metadata/purchase_orders?recordIds=1,999")).status
    ).toBe(404);
    expect(
      (await api.request("/metadata/purchase_orders?recordIds=1")).status
    ).toBe(200);
  });
});
