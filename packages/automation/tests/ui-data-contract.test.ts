import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createAutomationClient } from "../src/ui/data.js";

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


describe("automation UI data layer wires to plugin routes", () => {
  it("save creates new and PUTs existing; logs from /automations/logs", async () => {
    const { calls, client } = fakeClient([]);
    const api = createAutomationClient(client);
    await api.listRules("orders");
    await api.saveRule({ id: "r1" } as any);
    await api.saveRule({ id: "r1" } as any, new Set(["r1"]));
    await api.listLogs();
    await api.deleteRule("r1");
    expect(calls.map(([m, p]) => `${m} ${p}`)).toEqual([
      "GET /automations",
      "POST /automations",
      "PUT /automations/r1",
      "GET /automations/logs",
      "DELETE /automations/r1",
    ]);
    expect(api).not.toHaveProperty("clearLogs");
  });
});
