import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope, SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { createWebhookPlugin } from "../src/plugin.js";
import {
  createMemoryDeliveryStore,
  createMemoryOutboxStore,
  createMemoryWebhookEndpointStore,
} from "../src/store.js";
import { createWebhookManager } from "../src/manager.js";
import {
  createDrizzleDeliveryStore,
  createDrizzleWebhookEndpointStore,
} from "../src/drizzle.js";
import {
  declareWebhookDeliveryTable,
  declareWebhookEndpointTable,
} from "../src/schema/sqlite.js";
import { createTestDb } from "./fixtures.js";

/**
 * C4 matrix: tenant A (a tenant admin who passes `authorize`) cannot
 * read/delete/clear tenant B's endpoints or deliveries, unresolved
 * tenant is 403 (never all/global), and cross-tenant id reuse is 409.
 */
function setup() {
  const endpointStore = createMemoryWebhookEndpointStore();
  const deliveryStore = createMemoryDeliveryStore();
  const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [
      createWebhookPlugin({
        authorize: async () => true, // tenant admin gate passes for both tenants
        endpointStore,
        deliveryStore,
        outboxStore: createMemoryOutboxStore(),
        fetchFn: fetchFn as any,
      }),
    ],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, endpointStore, deliveryStore, fetchFn };
}

const endpointB = {
  id: "whB",
  url: "https://hooks.test/b",
  secret: "b-secret",
  events: ["*"],
  enabled: true,
  tenantId: "tenant-b",
};
const deliveryB = {
  id: "delB",
  tenantId: "tenant-b",
  endpointUrl: "https://hooks.test/b",
  event: "posts.create",
  attempt: 1,
  statusCode: 200,
  durationMs: 1,
  timestamp: new Date().toISOString(),
};

describe("C4 webhooks tenant isolation", () => {
  it("A cannot list/read/delete B's endpoint; unresolved is 403", async () => {
    const { api, as, endpointStore } = setup();
    await endpointStore.register({ ...endpointB });

    const listA = await (await api.request("/webhooks", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/webhooks/whB", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/webhooks/whB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    // B's endpoint is untouched and still visible to B.
    expect((await api.request("/webhooks/whB", as("tenant-b"))).status).toBe(200);

    for (const path of ["/webhooks", "/webhooks/whB", "/webhooks/deliveries"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }
    expect(
      (await api.request("/webhooks/deliveries/clear", { method: "POST", ...as() })).status
    ).toBe(403);
    expect(
      (await api.request("/webhooks", {
        method: "POST",
        ...as(),
        body: JSON.stringify({ url: "https://hooks.test/a", secret: "s" }),
      })).status
    ).toBe(403);
  });

  it("cross-tenant id reuse is 409 and never overwrites B", async () => {
    const { api, as, endpointStore } = setup();
    await endpointStore.register({ ...endpointB });

    const res = await api.request("/webhooks", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ id: "whB", url: "https://evil.test/", secret: "x" }),
    });
    expect(res.status).toBe(409);
    const stillB = await endpointStore.get("whB", tenantScope("tenant-b"));
    expect(stillB?.url).toBe("https://hooks.test/b");
    expect(stillB?.tenantId).toBe("tenant-b");

    // Body tenantId is ignored; the caller's tenant is stamped.
    const created = await api.request("/webhooks", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({
        id: "whA",
        url: "https://hooks.test/a",
        secret: "s",
        tenantId: "tenant-b",
      }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
    // Same-tenant duplicate id is also a conflict, not an upsert.
    const dup = await api.request("/webhooks", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ id: "whA", url: "https://hooks.test/a2", secret: "s" }),
    });
    expect(dup.status).toBe(409);
  });

  it("deliveries: A cannot read B's, clear is tenant-scoped", async () => {
    const { api, as, deliveryStore } = setup();
    await deliveryStore.record({ ...deliveryB });
    await deliveryStore.record({ ...deliveryB, id: "delA", tenantId: "tenant-a" });

    const listA = await (await api.request("/webhooks/deliveries", as("tenant-a"))).json() as any;
    expect(listA.data.map((d: any) => d.id)).toEqual(["delA"]);
    expect((await api.request("/webhooks/deliveries/delB", as("tenant-a"))).status).toBe(404);
    expect((await api.request("/webhooks/deliveries/delB", as("tenant-b"))).status).toBe(200);

    await api.request("/webhooks/deliveries/clear", { method: "POST", ...as("tenant-a") });
    expect(await deliveryStore.list({ tenant: tenantScope("tenant-a") })).toHaveLength(0);
    expect(await deliveryStore.list({ tenant: tenantScope("tenant-b") })).toHaveLength(1);
  });

  it("test ping delivery is stamped with the caller's tenant", async () => {
    const { api, as, deliveryStore } = setup();
    const res = await api.request("/webhooks/test", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ url: "https://hooks.test/a", secret: "s" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.tenantId).toBe("tenant-a");
    expect(await deliveryStore.list({ tenant: tenantScope("tenant-a") })).toHaveLength(1);
    expect(await deliveryStore.list({ tenant: tenantScope("tenant-b") })).toHaveLength(0);
    expect(
      (await api.request("/webhooks/test", {
        method: "POST",
        ...as(),
        body: JSON.stringify({ url: "https://hooks.test/a", secret: "s" }),
      })).status
    ).toBe(403);
  });

  it("no global endpoints: static endpoint without tenantId fails at boot", () => {
    expect(() =>
      createWebhookPlugin({
        public: true,
        endpointStore: createMemoryWebhookEndpointStore(),
        outboxStore: createMemoryOutboxStore(),
        deliveryStore: createMemoryDeliveryStore(),
        endpoints: [{ id: "g", url: "https://hooks.test/g", secret: "s", events: ["*"], enabled: true }],
      })
    ).toThrow(/no tenantId/);
    expect(() => createWebhookManager({ initialEndpoints: [{ ...endpointB, tenantId: undefined }] })).toThrow(
      /no tenantId/
    );
  });

  it("manager dispatch is tenant-equality: global/tenant-less never crosses", async () => {
    const fetchFn = vi.fn(async () => new Response("ok"));
    const manager = createWebhookManager({ fetchFn: fetchFn as any, initialEndpoints: [{ ...endpointB }] });
    // Tenant-less event does not reach B's endpoint.
    expect(await manager.dispatch({ event: "posts.create", resource: "posts", payload: {} })).toHaveLength(0);
    // Another tenant's event does not either.
    expect(
      await manager.dispatch({ event: "posts.create", resource: "posts", payload: {}, tenantId: "tenant-a" })
    ).toHaveLength(0);
    const delivered = await manager.dispatch({
      event: "posts.create",
      resource: "posts",
      payload: {},
      tenantId: "tenant-b",
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.tenantId).toBe("tenant-b");
    expect(manager.getDeliveries({ tenant: tenantScope("tenant-a") })).toHaveLength(0);
    expect(manager.getEndpoint("whB", tenantScope("tenant-a"))).toBeUndefined();
    expect(manager.deleteEndpoint("whB", tenantScope("tenant-a"))).toBe(false);
    manager.clearDeliveries(tenantScope("tenant-a"));
    expect(manager.getDeliveries({ tenant: tenantScope("tenant-b") })).toHaveLength(1);
  });

  it("single-tenant opt-out: bucket scope sees legacy unstamped rows", async () => {
    const endpointStore = createMemoryWebhookEndpointStore([
      { id: "legacy", url: "https://hooks.test/l", secret: "s", events: ["*"], enabled: true },
    ]);
    const app = createApp({
      adapter: {} as any,
      plugins: [
        createWebhookPlugin({ public: true, tenancy: { mode: "single" }, endpointStore, outboxStore: createMemoryOutboxStore(), deliveryStore: createMemoryDeliveryStore() }),
      ],
    } as any);
    const api = app.defineApi({});
    const list = await (await api.request("/webhooks")).json() as any;
    expect(list.data.map((e: any) => e.id)).toEqual(["legacy"]);
    expect((await api.request("/webhooks/legacy")).status).toBe(200);
  });

  it("drizzle stores filter deliveries/endpoints by tenant in SQL", async () => {
    const { db } = await createTestDb();
    const endpoints = createDrizzleWebhookEndpointStore({ db, table: declareWebhookEndpointTable() });
    const deliveries = createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() });
    await endpoints.register({ ...endpointB });
    await deliveries.record({ ...deliveryB });
    await deliveries.record({ ...deliveryB, id: "delA", tenantId: "tenant-a" });

    expect(await endpoints.list(tenantScope("tenant-a"))).toHaveLength(0);
    expect(await endpoints.get("whB", tenantScope("tenant-a"))).toBeUndefined();
    expect(await endpoints.delete("whB", tenantScope("tenant-a"))).toBe(false);
    await expect(
      endpoints.register({ ...endpointB, url: "https://evil.test/", tenantId: "tenant-a" }, tenantScope("tenant-a"))
    ).rejects.toMatchObject({ code: "TENANT_ID_CONFLICT", status: 409 });

    const listA = await deliveries.list({ tenant: tenantScope("tenant-a") });
    expect(listA.map((d) => d.id)).toEqual(["delA"]);
    expect(listA[0]!.tenantId).toBe("tenant-a");
    expect(await deliveries.get("delB", tenantScope("tenant-a"))).toBeUndefined();
    await deliveries.clear(tenantScope("tenant-a"));
    expect(await deliveries.list({ tenant: SYSTEM_TENANT_SCOPE })).toHaveLength(1);
  });
});
