import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../src/store.js";

/**
 * Shared definitions + tenant-scoped values (P1 fix 6): definitions
 * are the same for all tenants; values fail closed per tenant.
 */
const warranty = {
  id: "md1",
  resource: "purchase_orders",
  name: "warrantyMonths",
  label: "Warranty (months)",
  type: "number" as const,
  required: true,
};

function setup() {
  const definitions = createMemoryMetadataDefinitionStore([{ ...warranty }]);
  const plugin = createMetadataPlugin({
    // Tenant admin: values + definition reads. Redefining the
    // shared shape needs the operator header, via the separate hook.
    authorize: async () => true,
    authorizeDefinitions: async (c: any) => c.req.header("x-operator") === "1",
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

describe("metadata shared definitions, tenant-scoped values", () => {
  it("every tenant sees the same definitions; unresolved tenant still 403 on routes", async () => {
    const { api, as, definitions } = setup();
    for (const tenant of ["tenant-a", "tenant-b"]) {
      const list = (await (
        await api.request("/metadata/definitions", as(tenant))
      ).json()) as any;
      expect(list.data).toHaveLength(1);
      expect(list.data[0].id).toBe("md1");
      expect(
        (await api.request("/metadata/definitions/md1", as(tenant))).status
      ).toBe(200);
    }
    for (const path of [
      "/metadata/definitions",
      "/metadata/definitions/md1",
      "/metadata/purchase_orders/1",
    ]) {
      expect((await api.request(path, as())).status).toBe(403);
    }

    // Id reuse is a 409 for any tenant (one shared definition).
    const conflict = await api.request("/metadata/definitions", {
      method: "POST",
      headers: { ...as("tenant-a").headers, "x-operator": "1" },
      body: JSON.stringify({ ...warranty, label: "clone" }),
    });
    expect(conflict.status).toBe(409);

    // A definition created by the operator is immediately every tenant's;
    // a legacy tenantId in the body is ignored, never stored.
    // The operator needs no tenant: definitions carry none.
    const created = await api.request("/metadata/definitions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-operator": "1" },
      body: JSON.stringify({
        id: "md2",
        resource: "purchase_orders",
        name: "grade",
        label: "Grade",
        type: "select",
        options: ["a", "b"],
        tenantId: "tenant-a",
      }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBeUndefined();
    const listB = (await (
      await api.request("/metadata/definitions", as("tenant-b"))
    ).json()) as any;
    expect(listB.data).toHaveLength(2);
    expect((await definitions.get("md2"))?.name).toBe("grade");
  });

  it("a tenant admin cannot redefine the shared shape", async () => {
    const { api, as, definitions } = setup();
    // authorize passes (tenant admin) but authorizeDefinitions does
    // not: every definition write verb denies, and nothing changes.
    for (const [method, path, body] of [
      ["POST", "/metadata/definitions", { ...warranty, id: "mdX", name: "grade" }],
      ["PUT", "/metadata/definitions/md1", { ...warranty, type: "text" }],
      ["DELETE", "/metadata/definitions/md1", undefined],
    ] as const) {
      const res = await api.request(path, {
        method,
        ...as("tenant-a"),
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(res.status).toBe(403);
    }
    expect((await definitions.get("md1"))?.type).toBe("number");
    expect(await definitions.get("mdX")).toBeUndefined();
    // The same tenant admin still reads definitions and writes values.
    expect((await api.request("/metadata/definitions", as("tenant-a"))).status).toBe(200);
    expect(
      (
        await api.request("/metadata/purchase_orders/9", {
          method: "PUT",
          ...as("tenant-a"),
          body: JSON.stringify({ values: { warrantyMonths: 6 } }),
        })
      ).status
    ).toBe(200);
    // The operator hook alone suffices — it need not pass authorize
    // or resolve a tenant.
    const operator = await api.request("/metadata/definitions/md1", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-operator": "1" },
      body: JSON.stringify({ ...warranty, label: "Warranty (operator)" }),
    });
    expect(operator.status).toBe(200);
    expect((await definitions.get("md1"))?.label).toBe("Warranty (operator)");

    // Distinct, not layered: an operator who fails the tenant hook
    // (and resolves no tenant) still manages definitions, while
    // tenant-facing routes stay denied for them.
    const operatorOnly = createApp({
      adapter: {} as any,
      getContext: () => ({}),
      plugins: [
        createMetadataPlugin({
          authorize: async () => false,
          authorizeDefinitions: async () => true,
          definitions: createMemoryMetadataDefinitionStore([{ ...warranty }]),
          values: {
            purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
          },
        }),
      ],
    } as any).defineApi({});
    expect(
      (
        await operatorOnly.request("/metadata/definitions/md1", {
          method: "DELETE",
        })
      ).status
    ).toBe(200);
    expect((await operatorOnly.request("/metadata/definitions")).status).toBe(403);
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
    await api.request("/metadata/purchase_orders/9", {
      method: "DELETE",
      ...as("tenant-a"),
    });
    const gotB = (await (
      await api.request("/metadata/purchase_orders/9", as("tenant-b"))
    ).json()) as any;
    expect(gotB.data.values).toEqual({ warrantyMonths: 18 });
  });

  it("validateWrite applies the shared definitions to every tenant", async () => {
    const { plugin } = setup();
    // Required shared field bites for both tenants on create.
    for (const tenantId of ["tenant-a", "tenant-b"]) {
      const result = await plugin.validateWrite!(
        {},
        { resource: "purchase_orders", action: "create", tenantId }
      );
      expect(result.valid).toBe(false);
    }
    const ok = await plugin.validateWrite!(
      { metadata: { warrantyMonths: 12 } },
      { resource: "purchase_orders", action: "create", tenantId: "tenant-a" }
    );
    expect(ok.valid).toBe(true);
    // Unresolved tenant + supplied metadata fails closed (values are
    // tenant-scoped); without metadata, shared required still bites.
    const unresolved = await plugin.validateWrite!(
      { metadata: { warrantyMonths: 12 } },
      { resource: "purchase_orders", action: "create", tenantId: null }
    );
    expect(unresolved.valid).toBe(false);
    expect(unresolved.errors?._tenant).toBeTruthy();
    // A resource that is not metadata-enabled is untouched.
    const other = await plugin.validateWrite!(
      { metadata: { anything: 1 } },
      {
        resource: "invoices",
        action: "create",
        tenantId: "tenant-b",
        metadataEnabled: false,
      }
    );
    expect(other.valid).toBe(true);
  });

  it("seeded definitions need no tenantId in multi mode (shared)", async () => {
    const definitions = createMemoryMetadataDefinitionStore();
    createMetadataPlugin({
      public: true,
      definitions,
      values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
      seed: [{ ...warranty }],
    });
    // Seeding is async; poll briefly for the row to land.
    for (let i = 0; i < 50 && !(await definitions.get("md1")); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((await definitions.get("md1"))?.name).toBe("warrantyMonths");
  });
});
