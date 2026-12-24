import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createWebhooksClient } from "../src/ui/data.js";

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


describe("webhooks UI data layer wires to plugin routes", () => {
  it("endpoints / test / deliveries hit /webhooks routes; no fake retry", async () => {
    const { calls, client } = fakeClient([]);
    const api = createWebhooksClient(client);
    await api.listEndpoints();
    await api.saveEndpoint({ id: "w1", url: "https://x.example/hook", secret: "s" } as any);
    await api.testEndpoint({ url: "https://x.example/hook", secret: "s" });
    await api.listDeliveries({ status: "failed" });
    await api.clearDeliveries();
    await api.deleteEndpoint("w1");
    expect(calls.map(([m, p]) => `${m} ${p}`)).toEqual([
      "GET /webhooks",
      "POST /webhooks",
      "POST /webhooks/test",
      "GET /webhooks/deliveries",
      "POST /webhooks/deliveries/clear",
      "DELETE /webhooks/w1",
    ]);
    expect(api).not.toHaveProperty("retryDelivery");
  });
});
