import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createMediaClient } from "../src/ui/data.js";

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


describe("media UI data layer wires to plugin routes", () => {
  it("list/register/delete hit /media routes (register by URL, no binary upload)", async () => {
    const { calls, client } = fakeClient([]);
    const api = createMediaClient(client);
    await api.listAssets({ collection: "products" });
    await api.registerAsset({ filename: "a.png", url: "https://cdn.example/a.png" });
    await api.deleteAsset("m1");
    expect(calls.map(([m, p]) => `${m} ${p}`)).toEqual([
      "GET /media",
      "POST /media",
      "DELETE /media/m1",
    ]);
  });
});
