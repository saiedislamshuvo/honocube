import { describe, it, expect } from "vitest";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
import { createApp } from "@honocube/api";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../src/store.js";

/**
 * Tenant-scoped definitions (shared + own overlay) + tenant-scoped
 * values: a tenant's own definitions shadow the shared set for that
 * tenant only; values fail closed per tenant and validate against
 * the writing tenant's effective definitions.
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
    // Tenant admin: values, definition reads, own definition
    // writes. Redefining the shared shape needs the operator
    // header, via the separate hook.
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

describe("metadata tenant definitions (overlay), tenant-scoped values", () => {
  it("every tenant sees the shared definitions; unresolved tenant still 403 on routes", async () => {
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

    // Id reuse is a 409 for any tenant (ids are global).
    const conflict = await api.request("/metadata/definitions", {
      method: "POST",
      headers: { ...as("tenant-a").headers, "x-operator": "1" },
      body: JSON.stringify({ ...warranty, label: "clone" }),
    });
    expect(conflict.status).toBe(409);

    // A shared definition created by the operator (?shared=1) is
    // immediately every tenant's. The operator needs no tenant.
    // A tenantId in a shared body is rejected, never stripped.
    const rejected = await api.request("/metadata/definitions?shared=1", {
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
    expect(rejected.status).toBe(422);
    const created = await api.request("/metadata/definitions?shared=1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-operator": "1" },
      body: JSON.stringify({
        id: "md2",
        resource: "purchase_orders",
        name: "grade",
        label: "Grade",
        type: "select",
        options: ["a", "b"],
      }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBeUndefined();
    const listB = (await (
      await api.request("/metadata/definitions", as("tenant-b"))
    ).json()) as any;
    expect(listB.data).toHaveLength(2);
    expect((await definitions.get(SYSTEM_TENANT_SCOPE, "md2"))?.name).toBe(
      "grade"
    );
    // Without ?shared=1 the operator has no tenant to own a
    // definition: 403 tenant-required, not a silent shared write.
    const noTenant = await api.request("/metadata/definitions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-operator": "1" },
      body: JSON.stringify({
        id: "md3",
        resource: "purchase_orders",
        name: "serial",
        label: "Serial",
        type: "text",
      }),
    });
    expect(noTenant.status).toBe(403);
  });

  it("a tenant admin cannot redefine the shared shape, but manages its own", async () => {
    const { api, as, definitions } = setup();
    // authorize passes (tenant admin) but authorizeDefinitions does
    // not: shared writes deny by every verb, nothing shared changes.
    for (const [method, path, body] of [
      [
        "POST",
        "/metadata/definitions?shared=1",
        { ...warranty, id: "mdX", name: "grade" },
      ],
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
    expect(
      (await definitions.get(SYSTEM_TENANT_SCOPE, "md1"))?.type
    ).toBe("number");
    expect(
      await definitions.get(SYSTEM_TENANT_SCOPE, "mdX")
    ).toBeUndefined();
    // The same POST without ?shared=1 is tenant-a's OWN definition:
    // created, stamped from context, invisible to tenant-b.
    const own = await api.request("/metadata/definitions", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({
        id: "md-a-grade",
        resource: "purchase_orders",
        name: "grade",
        label: "Grade (A)",
        type: "text",
      }),
    });
    expect(own.status).toBe(201);
    expect(((await own.json()) as any).data.tenantId).toBe("tenant-a");
    expect(
      (await api.request("/metadata/definitions/md-a-grade", as("tenant-b")))
        .status
    ).toBe(404);
    // A body tenantId naming another tenant is rejected, not honoured.
    const forged = await api.request("/metadata/definitions", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({
        id: "md-forged",
        resource: "purchase_orders",
        name: "forged",
        label: "Forged",
        type: "text",
        tenantId: "tenant-b",
      }),
    });
    expect(forged.status).toBe(403);
    expect(
      await definitions.get(SYSTEM_TENANT_SCOPE, "md-forged")
    ).toBeUndefined();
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
    expect(
      (await definitions.get(SYSTEM_TENANT_SCOPE, "md1"))?.label
    ).toBe("Warranty (operator)");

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
    // ...while the shared set itself is operator-readable.
    expect(
      (await operatorOnly.request("/metadata/definitions?shared=1")).status
    ).toBe(200);
  });

  it("overlay over HTTP: tenant shadow validates its writes, other tenant unaffected", async () => {
    const { api, as } = setup();
    // Tenant A shadows the shared required number with optional text.
    const shadow = await api.request("/metadata/definitions", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({
        id: "md-a-warranty",
        resource: "purchase_orders",
        name: "warrantyMonths",
        label: "Warranty (A)",
        type: "text",
      }),
    });
    expect(shadow.status).toBe(201);
    const listA = (await (
      await api.request("/metadata/definitions", as("tenant-a"))
    ).json()) as any;
    expect(listA.data).toHaveLength(1);
    expect(listA.data[0].id).toBe("md-a-warranty");
    const listB = (await (
      await api.request("/metadata/definitions", as("tenant-b"))
    ).json()) as any;
    expect(listB.data[0].id).toBe("md1");
    // A writes text; B still owes the shared required number.
    expect(
      (
        await api.request("/metadata/purchase_orders/1", {
          method: "PUT",
          ...as("tenant-a"),
          body: JSON.stringify({ values: { warrantyMonths: "lifetime" } }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api.request("/metadata/purchase_orders/1", {
          method: "PUT",
          ...as("tenant-b"),
          body: JSON.stringify({ values: { warrantyMonths: "lifetime" } }),
        })
      ).status
    ).toBe(422);
    // B cannot update or delete A's shadow (404, existence hidden);
    // A can update and delete its own, restoring the shared shape.
    expect(
      (
        await api.request("/metadata/definitions/md-a-warranty", {
          method: "PUT",
          ...as("tenant-b"),
          body: JSON.stringify({ label: "Hijack" }),
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api.request("/metadata/definitions/md-a-warranty", {
          method: "DELETE",
          ...as("tenant-b"),
        })
      ).status
    ).toBe(404);
    expect(
      (
        await api.request("/metadata/definitions/md-a-warranty", {
          method: "PUT",
          ...as("tenant-a"),
          body: JSON.stringify({ label: "Warranty (A2)" }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api.request("/metadata/definitions/md-a-warranty", {
          method: "DELETE",
          ...as("tenant-a"),
        })
      ).status
    ).toBe(200);
    const restoredA = (await (
      await api.request("/metadata/definitions", as("tenant-a"))
    ).json()) as any;
    expect(restoredA.data[0].id).toBe("md1");
  });

  it("default deny: no hooks, no public — own and shared writes both 403", async () => {
    const api = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({
        tenantId: c.req.header("x-tenant") || undefined,
      }),
      plugins: [
        createMetadataPlugin({
          definitions: createMemoryMetadataDefinitionStore([{ ...warranty }]),
          values: {
            purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
          },
        }),
      ],
    } as any).defineApi({});
    const headers = {
      "content-type": "application/json",
      "x-tenant": "tenant-a",
    };
    for (const [method, path] of [
      ["POST", "/metadata/definitions"],
      ["POST", "/metadata/definitions?shared=1"],
      ["PUT", "/metadata/definitions/md1"],
      ["DELETE", "/metadata/definitions/md1"],
      ["GET", "/metadata/definitions"],
    ] as const) {
      const res = await api.request(path, {
        method,
        headers,
        body:
          method === "POST" || method === "PUT"
            ? JSON.stringify({ ...warranty, id: "md-new", name: "grade" })
            : undefined,
      });
      expect(res.status).toBe(403);
    }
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

  it("validateWrite applies effective definitions per tenant", async () => {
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

  it("seeded definitions: no tenantId = shared, tenantId = own", async () => {
    const definitions = createMemoryMetadataDefinitionStore();
    createMetadataPlugin({
      public: true,
      definitions,
      values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
      seed: [
        { ...warranty },
        {
          id: "md-a-region",
          tenantId: "tenant-a",
          resource: "purchase_orders",
          name: "region",
          label: "Region",
          type: "text",
        },
      ],
    });
    // Seeding is async; poll briefly for the rows to land.
    for (
      let i = 0;
      i < 50 && !(await definitions.get(SYSTEM_TENANT_SCOPE, "md1"));
      i++
    ) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(
      (await definitions.get(SYSTEM_TENANT_SCOPE, "md1"))?.name
    ).toBe("warrantyMonths");
    expect(
      (await definitions.get(tenantScope("tenant-a"), "md1"))?.tenantId
    ).toBeUndefined();
    expect(
      (await definitions.get(tenantScope("tenant-a"), "md-a-region"))
        ?.tenantId
    ).toBe("tenant-a");
    expect(
      await definitions.get(tenantScope("tenant-b"), "md-a-region")
    ).toBeUndefined();
  });
});

describe("metadata single mode: no tenant concepts", () => {
  it("plain definitions behind authorize; tenantId rejected; authorizeDefinitions throws", async () => {
    const definitions = createMemoryMetadataDefinitionStore();
    const api = createApp({
      adapter: {} as any,
      plugins: [
        createMetadataPlugin({
          tenancy: { mode: "single" },
          authorize: async () => true,
          definitions,
          values: {
            purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
          },
          seed: [{ ...warranty }],
        }),
      ],
    } as any).defineApi({});
    const json = { headers: { "content-type": "application/json" } };
    // No tenant header anywhere: list/create/delete just work.
    const list = (await (await api.request("/metadata/definitions")).json()) as any;
    expect(list.data).toHaveLength(1);
    expect(list.data[0].tenantId).toBeUndefined();
    const created = await api.request("/metadata/definitions", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        id: "md2",
        resource: "purchase_orders",
        name: "grade",
        label: "Grade",
        type: "text",
      }),
    });
    expect(created.status).toBe(201);
    // tenantId in the body is rejected loudly, never stripped.
    const forged = await api.request("/metadata/definitions", {
      method: "POST",
      ...json,
      body: JSON.stringify({
        id: "md3",
        resource: "purchase_orders",
        name: "region",
        label: "Region",
        type: "text",
        tenantId: "tenant-a",
      }),
    });
    expect(forged.status).toBe(422);
    expect(
      (
        await api.request("/metadata/definitions/md2", {
          method: "DELETE",
          ...json,
        })
      ).status
    ).toBe(200);
    // The operator hook has no meaning without tenancy: loud throw
    // instead of silently weakening the gate it was meant to be.
    expect(() =>
      createMetadataPlugin({
        tenancy: { mode: "single" },
        authorizeDefinitions: async () => true,
        definitions: createMemoryMetadataDefinitionStore(),
        values: {
          purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
        },
      })
    ).toThrow(/authorizeDefinitions only guards shared/);
    expect(() =>
      createMetadataPlugin({
        tenancy: { mode: "single" },
        definitions: createMemoryMetadataDefinitionStore(),
        values: {
          purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
        },
        seed: [{ ...warranty, tenantId: "tenant-a" }],
      })
    ).toThrow(/tenancy is not enabled/);
  });
});
