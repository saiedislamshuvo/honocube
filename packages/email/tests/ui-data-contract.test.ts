import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createEmailClient } from "../src/ui/data.js";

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


describe("email UI data layer wires to plugin routes", () => {
  it("templates CRUD + render + send hit /email-templates routes", async () => {
    const { calls, client } = fakeClient([]);
    const api = createEmailClient(client);
    await api.listTemplates();
    await api.saveTemplate({ id: "welcome", subject: "Hi" } as any);
    await api.renderTemplate("welcome", { name: "A" });
    await api.sendTest("welcome", "a@example.com");
    await api.deleteTemplate("welcome");
    expect(calls).toEqual([
      ["GET", "/email-templates", undefined],
      ["POST", "/email-templates", { id: "welcome", subject: "Hi" }],
      ["POST", "/email-templates/welcome/render", { data: { name: "A" } }],
      ["POST", "/email-templates/welcome/send", { to: "a@example.com", data: {} }],
      ["DELETE", "/email-templates/welcome"],
    ]);
  });
});
