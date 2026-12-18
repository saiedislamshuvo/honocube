import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createAuditPlugin } from "../src/plugin.js";
import { createMemoryAuditLogStore } from "../src/store.js";

/** C4 matrix for audit: A cannot read/trail/clear B's entries, manual
 * entries are actor/tenant-forced with source:"manual", unresolved 403. */
function setup() {
  const store = createMemoryAuditLogStore();
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({
      tenantId: c.req.header("x-tenant") || undefined,
      userId: c.req.header("x-user") || undefined,
    }),
    plugins: [createAuditPlugin({ store, authorize: async () => true })],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string, user?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
      ...(user ? { "x-user": user } : {}),
    },
  });
  return { api, as, store };
}

const entryB = {
  id: "audB",
  resource: "posts",
  recordId: "1",
  action: "update" as const,
  actorId: "user-b",
  tenantId: "tenant-b",
  source: "kernel",
  timestamp: new Date().toISOString(),
};

describe("C4 audit tenant isolation", () => {
  it("A cannot list/read/trail B's entries; unresolved is 403", async () => {
    const { api, as, store } = setup();
    await store.record({ ...entryB });

    const listA = await (await api.request("/audit-logs", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/audit-logs/audB", as("tenant-a"))).status).toBe(404);
    const trailA = await (await api.request("/audit-logs/resource/posts/1", as("tenant-a"))).json() as any;
    expect(trailA.data).toHaveLength(0);
    expect((await api.request("/audit-logs/audB", as("tenant-b"))).status).toBe(200);

    for (const path of ["/audit-logs", "/audit-logs/audB", "/audit-logs/resource/posts/1"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }
    expect((await api.request("/audit-logs/clear", { method: "POST", ...as() })).status).toBe(403);
  });

  it("clear only clears the caller's tenant", async () => {
    const { api, as, store } = setup();
    await store.record({ ...entryB });
    await store.record({ ...entryB, id: "audA", tenantId: "tenant-a" });
    await api.request("/audit-logs/clear", { method: "POST", ...as("tenant-a") });
    expect(await store.getEntries(tenantScope("tenant-a"))).toHaveLength(0);
    expect(await store.getEntries(tenantScope("tenant-b"))).toHaveLength(1);
  });

  it("manual entry forces actor/tenant/id/timestamp and marks source manual", async () => {
    const { api, as, store } = setup();
    const res = await api.request("/audit-logs", {
      method: "POST",
      ...as("tenant-a", "user-a"),
      body: JSON.stringify({
        id: "forged-id",
        resource: "orders",
        recordId: "77",
        action: "update",
        actorId: "user-b",
        impersonatorId: "admin",
        tenantId: "tenant-b",
        source: "kernel",
        timestamp: "2000-01-01T00:00:00.000Z",
        diff: [{ field: "price", from: 1, to: 2 }],
      }),
    });
    expect(res.status).toBe(201);
    const data = ((await res.json()) as any).data;
    expect(data.id).not.toBe("forged-id");
    expect(data.actorId).toBe("user-a");
    expect(data.tenantId).toBe("tenant-a");
    expect(data.source).toBe("manual");
    expect(data.impersonatorId).toBeNull();
    expect(data.timestamp).not.toBe("2000-01-01T00:00:00.000Z");
    expect(data.diff).toBeUndefined();
    expect(await store.getEntries(tenantScope("tenant-b"))).toHaveLength(0);

    // Unresolved tenant cannot inject a manual entry at all.
    expect(
      (await api.request("/audit-logs", {
        method: "POST",
        ...as(undefined, "user-a"),
        body: JSON.stringify({ resource: "orders", recordId: "1", action: "update" }),
      })).status
    ).toBe(403);
  });

  it("authorize action separates clear from read", async () => {
    const store = createMemoryAuditLogStore();
    const app = createApp({
      adapter: {} as any,
      getContext: () => ({ tenantId: "tenant-a" }),
      plugins: [
        createAuditPlugin({
          store,
          authorize: async (_c: any, _ctx: any, { action }: any) => action === "read",
        }),
      ],
    } as any);
    const api = app.defineApi({});
    expect((await api.request("/audit-logs")).status).toBe(200);
    expect((await api.request("/audit-logs/clear", { method: "POST" })).status).toBe(403);
  });
});
