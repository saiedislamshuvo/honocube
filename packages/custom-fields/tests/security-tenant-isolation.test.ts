import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createCustomFieldsPlugin } from "../src/plugin.js";
import { createMemoryCustomFieldDefStore } from "../src/store.js";

/** C4 matrix for custom fields, incl. tenant-scoped validateWrite. */
const defB = {
  id: "cfB",
  collection: "posts",
  name: "warrantyMonths",
  label: "Warranty (months)",
  type: "number" as const,
  required: true,
  tenantId: "tenant-b",
};

function setup() {
  const store = createMemoryCustomFieldDefStore([{ ...defB }]);
  const plugin = createCustomFieldsPlugin({ authorize: async () => true, store });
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
  return { api, as, store, plugin };
}

describe("C4 custom-fields tenant isolation", () => {
  it("A cannot list/read/update/delete B's definition; unresolved 403; id reuse 409", async () => {
    const { api, as, store } = setup();
    const listA = await (await api.request("/custom-fields", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/custom-fields/cfB", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/custom-fields/cfB", {
        method: "PUT", ...as("tenant-a"),
        body: JSON.stringify({ label: "stolen", tenantId: "tenant-a" }),
      })).status
    ).toBe(404);
    expect(
      (await api.request("/custom-fields/cfB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    expect((await store.get("cfB", tenantScope("tenant-b")))?.label).toBe("Warranty (months)");
    expect((await api.request("/custom-fields/cfB", as("tenant-b"))).status).toBe(200);
    for (const path of ["/custom-fields", "/custom-fields/cfB"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }

    const conflict = await api.request("/custom-fields", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...defB, label: "clone" }),
    });
    expect(conflict.status).toBe(409);

    const created = await api.request("/custom-fields", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...defB, id: "cfA", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
  });

  it("validateWrite applies only the writing tenant's definitions", async () => {
    const { plugin } = setup();
    // B's required field constrains B's writes...
    const forB = await plugin.validateWrite!({}, {
      resource: "posts",
      action: "create",
      tenantId: "tenant-b",
    });
    expect(forB.valid).toBe(false);
    // ...but not A's writes (previously B's defs broke every tenant).
    const forA = await plugin.validateWrite!({}, {
      resource: "posts",
      action: "create",
      tenantId: "tenant-a",
    });
    expect(forA.valid).toBe(true);
    // Unresolved tenant fails closed instead of applying B's/global defs.
    const unresolved = await plugin.validateWrite!({}, {
      resource: "posts",
      action: "create",
      tenantId: null,
    });
    expect(unresolved.valid).toBe(false);
  });

  it("seeded definition without tenant fails at plugin boot in multi mode", () => {
    expect(() =>
      createCustomFieldsPlugin({ public: true, store: createMemoryCustomFieldDefStore(), definitions: [{ ...defB, tenantId: undefined }] })
    ).toThrow(/no tenantId/);
  });
});
