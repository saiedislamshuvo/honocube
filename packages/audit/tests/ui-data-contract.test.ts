import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createAuditClient } from "../src/ui/data.js";

/** Records calls; returns a { data } envelope like the plugin routes. */
function fakeClient(data: unknown = []) {
  const calls: Array<[string, string, unknown?]> = [];
  const client = {
    get: async (path: string, params?: unknown) => { calls.push(["GET", path, params]); return { data }; },
    post: async (path: string, body?: unknown) => { calls.push(["POST", path, body]); return { data }; },
    put: async (path: string, body?: unknown) => { calls.push(["PUT", path, body]); return { data }; },
    patch: async (path: string, body?: unknown) => { calls.push(["PATCH", path, body]); return { data }; },
    delete: async (path: string) => { calls.push(["DELETE", path]); return { data }; },
  } as unknown as ApiClient;
  return { calls, client };
}


describe("audit UI data layer wires to plugin routes", () => {
  it("list / trail / clear hit /audit-logs routes", async () => {
    const { calls, client } = fakeClient([{ id: "a1" }]);
    const api = createAuditClient(client);
    await expect(api.listEntries({ resource: "orders", limit: 10 })).resolves.toEqual([{ id: "a1" }]);
    await api.recordTrail("orders", 42);
    await api.clearAudit();
    expect(calls).toEqual([
      ["GET", "/audit-logs", { resource: "orders", limit: 10 }],
      ["GET", "/audit-logs/resource/orders/42", undefined],
      ["POST", "/audit-logs/clear", {}],
    ]);
  });
});
