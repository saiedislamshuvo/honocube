import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createMetadataClient } from "../src/ui/data.js";

/** Records calls; returns a { data } envelope like the plugin routes. */
function fakeClient(data: unknown = []) {
  const calls: Array<[string, string, unknown?]> = [];
  const client = {
    get: async (path: string, params?: unknown) => { calls.push(["GET", path, params]); return { data }; },
    post: async (path: string, body?: unknown, init?: unknown) => { calls.push(["POST", path, init ?? body]); return { data }; },
    put: async (path: string, body?: unknown) => { calls.push(["PUT", path, body]); return { data }; },
    patch: async (path: string, body?: unknown) => { calls.push(["PATCH", path, body]); return { data }; },
    delete: async (path: string) => { calls.push(["DELETE", path]); return { data }; },
  } as unknown as ApiClient;
  return { calls, client };
}


describe("metadata UI data layer wires to plugin routes", () => {
  it("definitions list/save/delete hit /metadata/definitions routes", async () => {
    const { calls, client } = fakeClient([]);
    const api = createMetadataClient(client);
    await api.listDefinitions("orders");
    await api.saveField("orders", { id: "f1", name: "priority" } as any);
    await api.saveField("orders", { id: "f1", name: "priority" } as any, new Set(["f1"]));
    await api.deleteField("f1");
    // Operator shared list/create carry ?shared=1.
    await api.listDefinitions("orders", { shared: true });
    await api.saveField(
      "orders",
      { id: "f2", name: "tier" } as any,
      undefined,
      { shared: true }
    );
    expect(calls.map(([m, p]) => `${m} ${p}`)).toEqual([
      "GET /metadata/definitions",
      "POST /metadata/definitions",
      "PUT /metadata/definitions/f1",
      "DELETE /metadata/definitions/f1",
      "GET /metadata/definitions",
      "POST /metadata/definitions",
    ]);
    expect(calls[0][2]).toEqual({ resource: "orders" });
    expect(calls[4][2]).toEqual({ resource: "orders", shared: "1" });
    expect(calls[5][2]).toEqual({ params: { shared: "1" } });
  });
});
