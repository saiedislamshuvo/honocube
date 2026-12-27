import { describe, expect, it } from "vitest";
import type { ApiClient } from "@honocube/core";
import { createNotificationsClient } from "../src/ui/data.js";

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


describe("notifications UI data layer wires to plugin routes", () => {
  it("bell + rules hit /notifications and /notification-rules incl. own-inbox mark-read", async () => {
    const { calls, client } = fakeClient([]);
    const api = createNotificationsClient(client);
    await api.listNotifications({ limit: 5 });
    await api.markAsRead("n9");
    await api.markAllAsRead();
    await api.listRules();
    await api.saveRule({ id: "n1" } as any, new Set(["n1"]));
    await api.deleteRule("n1");
    expect(calls.map(([m, p]) => `${m} ${p}`)).toEqual([
      "GET /notifications",
      "POST /notifications/n9/read",
      "POST /notifications/mark-all-read",
      "GET /notification-rules",
      "PUT /notification-rules/n1",
      "DELETE /notification-rules/n1",
    ]);
  });
});
