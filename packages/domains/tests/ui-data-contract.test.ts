import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createDomainsClient } from "../src/ui/data.js";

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


describe("domains UI data layer wires to plugin routes", () => {
  it("list/add/verify/primary/remove hit /domains routes", async () => {
    const { calls, client } = fakeClient([]);
    const api = createDomainsClient(client);
    await api.listDomains();
    await api.addDomain("shop.example.com", true);
    await api.verifyDomain("d1");
    await api.setPrimary("d1");
    await api.removeDomain("d1");
    expect(calls).toEqual([
      ["GET", "/domains", undefined],
      ["POST", "/domains", { domain: "shop.example.com", isPrimary: true }],
      ["POST", "/domains/d1/verify", {}],
      ["POST", "/domains/d1/primary", {}],
      ["DELETE", "/domains/d1"],
    ]);
  });
});
