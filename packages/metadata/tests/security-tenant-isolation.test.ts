import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../src/store.js";

/** C4 matrix for metadata definitions + values, incl. validateWrite. */
const defB = {
  id: "mdB",
  resource: "purchase_orders",
  name: "warrantyMonths",
  label: "Warranty (months)",
  type: "number" as const,
  required: true,
  tenantId: "tenant-b",
};

function setup() {
  const definitions = createMemoryMetadataDefinitionStore([{ ...defB }]);
  const plugin = createMetadataPlugin({
    authorize: async () => true,
    definitions,
    values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
  });
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [plugin],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, definitions, plugin };
}

describe("C4 metadata tenant isolation", () => {
  it("A cannot list/read/update/delete B's definition; unresolved 403; id reuse 409", async () => {
    const { api, as, definitions } = setup();
    const listA = (await (await api.request("/metadata/definitions", as("tenant-a"))).json()) as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/metadata/definitions/mdB", as("tenant-a"))).status).toBe(404);
    expect(
      (
        await api.request("/metadata/definitions/mdB", {
          method: "PUT",
          ...as("tenant-a"),
          body: JSON.stringify({ label: "stolen", tenantId: "tenant-a" }),
        })
      ).status
    ).toBe(404);
    expect(
      (await api.request("/metadata/definitions/mdB", { method: "DELETE", ...as("tenant-a") }))
        .status
    ).toBe(404);
    expect((await definitions.get("mdB", tenantScope("tenant-b")))?.label).toBe(
      "Warranty (months)"
    );
    expect((await api.request("/metadata/definitions/mdB", as("tenant-b"))).status).toBe(200);
    for (const path of ["/metadata/definitions", "/metadata/definitions/mdB", "/metadata/purchase_orders/1"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }

    const conflict = await api.request("/metadata/definitions", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...defB, label: "clone" }),
    });
    expect(conflict.status).toBe(409);

    const created = await api.request("/metadata/definitions", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...defB, id: "mdA", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
  });

  it("values are tenant-scoped: B's row is invisible and undeletable by A", async () => {
    const { api, as } = setup();
    const setB = await api.request("/metadata/purchase_orders/9", {
      method: "PUT",
      ...as("tenant-b"),
      body: JSON.stringify({ values: { warrantyMonths: 18 } }),
    });
    expect(setB.status).toBe(200);
    const gotA = (await (
      await api.request("/metadata/purchase_orders/9", as("tenant-a"))
    ).json()) as any;
    expect(gotA.data.values).toEqual({});
    expect(gotA.data.updatedAt).toBeUndefined();
    // A's delete does not touch B's row.
    await api.request("/metadata/purchase_orders/9", { method: "DELETE", ...as("tenant-a") });
    const gotB = (await (
      await api.request("/metadata/purchase_orders/9", as("tenant-b"))
    ).json()) as any;
    expect(gotB.data.values).toEqual({ warrantyMonths: 18 });
  });

  it("validateWrite applies only the writing tenant's definitions", async () => {
    const { plugin } = setup();
    const forB = await plugin.validateWrite!(
      {},
      { resource: "purchase_orders", action: "create", tenantId: "tenant-b" }
    );
    expect(forB.valid).toBe(false);
    const forA = await plugin.validateWrite!(
      {},
      { resource: "purchase_orders", action: "create", tenantId: "tenant-a" }
    );
    expect(forA.valid).toBe(true);
    // Unresolved tenant fails closed instead of applying B's/global defs.
    const unresolved = await plugin.validateWrite!(
      {},
      { resource: "purchase_orders", action: "create", tenantId: null }
    );
    expect(unresolved.valid).toBe(false);
    // A resource that is not metadata-enabled is untouched.
    const other = await plugin.validateWrite!(
      { metadata: { anything: 1 } },
      { resource: "invoices", action: "create", tenantId: "tenant-b" }
    );
    expect(other.valid).toBe(true);
  });

  it("seeded definition without tenant fails at plugin boot in multi mode", () => {
    expect(() =>
      createMetadataPlugin({
        public: true,
        definitions: createMemoryMetadataDefinitionStore(),
        values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
        seed: [{ ...defB, tenantId: undefined }],
      })
    ).toThrow(/no tenantId/);
  });
});
