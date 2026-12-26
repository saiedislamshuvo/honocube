import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "@honocube/api";
import { createWebhookPlugin } from "../src/plugin.js";
import {
  createMemoryOutboxStore,
  createMemoryDeliveryStore,
  createMemoryWebhookEndpointStore,
} from "../src/store.js";
import {
  createDrizzleOutboxStore,
  createDrizzleDeliveryStore,
  createDrizzleWebhookEndpointStore,
} from "../src/drizzle.js";
import {
  declareOutboxTable,
  declareWebhookDeliveryTable,
  declareWebhookEndpointTable,
} from "../src/schema/sqlite.js";
import { createTestDb, posts } from "./fixtures.js";

// Explicit store choice (no implicit memory default): tests that do
// not care about persistence pass memory stores deliberately.
const memoryStores = () => ({
  endpointStore: createMemoryWebhookEndpointStore(),
  outboxStore: createMemoryOutboxStore(),
  deliveryStore: createMemoryDeliveryStore(),
});

describe("Outbox delivery only starts after the native transaction commits (issue #369)", () => {
  it("does not deliver before commit or start another libSQL read while active", async () => {
    const { adapter, db } = await createTestDb();
    const outputStore = createDrizzleOutboxStore({ db, table: declareOutboxTable() });
    const endpointStore = createDrizzleWebhookEndpointStore({ db, table: declareWebhookEndpointTable() });
    const deliveryStore = createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() });
    const consoleErrors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const statuses: string[] = [];
    let delivered!: () => void;
    let failed!: (error: unknown) => void;
    const completed = new Promise<void>((resolve, reject) => { delivered = resolve; failed = reject; });
    const fetchFn = vi.fn(async () => {
      try {
      const result = await db.select().from(posts);
      statuses.push(result.length > 0 ? "committed" : "missing");
      delivered();
      return new Response("ok");
      } catch (error) { failed(error); throw error; }
    });
    const app = createApp({
      adapter,
      outbox: { enabledByDefault: true },
      plugins: [createWebhookPlugin({ public: true, tenancy: { mode: "single" }, outboxStore: outputStore,
        endpointStore,
        deliveryStore,
        endpoints: [{ id: "ep1", enabled: true, url: "https://hooks.test/a", secret: "x", events: ["posts.create"] }],
        fetchFn: fetchFn as any,
      })],
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: z.object({ title: z.string() }) });
    await new Promise((r) => setTimeout(r, 0));
    const response = await resource.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "committed" }) });
    expect(response.status).toBe(201);
    await completed;
    expect(statuses).toEqual(["committed"]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(consoleErrors).not.toHaveBeenCalled();
    consoleErrors.mockRestore();
  });

  it("never delivers a failed mutation", async () => {
    const { adapter } = await createTestDb();
    const responses = vi.fn(async () => new Response("ok"));
    const app = createApp({
      adapter,
      outbox: { enabledByDefault: true },
      plugins: [createWebhookPlugin({ public: true, tenancy: { mode: "single" }, ...memoryStores(), endpoints: [{ id: "ep1", enabled: true, url: "https://hooks.test/plain", secret: "x", events: ["*"] }],
        fetchFn: responses as any,
      })],
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: z.object({ title: z.string() }),
      hooks: { afterCreate: () => { throw new Error("rollback"); } },
    });
    expect((await resource.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "rollback" }) })).status).toBe(500);
    expect(responses).not.toHaveBeenCalled();
  });
});

describe("createWebhookPlugin — kernel outbox seam + admin routes (Issue #238)", () => {
  const fetchOk = () => vi.fn(async () => new Response("ok", { status: 200 }));

  it("receives outbox records from the kernel and delivers to matching endpoints", async () => {
    const { adapter } = await createTestDb();
    const fetchFn = fetchOk();
    const outboxStore = createMemoryOutboxStore();
    const deliveryStore = createMemoryDeliveryStore();
    const endpointStore = createMemoryWebhookEndpointStore();

    const app = createApp({
      adapter,
      outbox: { enabledByDefault: true },
      plugins: [
        createWebhookPlugin({ public: true, tenancy: { mode: "single" }, endpointStore,
          outboxStore,
          deliveryStore,
          fetchFn: fetchFn as any,
          mode: "sync",
          endpoints: [
            {
              id: "ep1",
              url: "https://hooks.test/a",
              secret: "whsec_a",
              events: ["posts.create"],
              enabled: true,
            },
          ],
        }),
      ],
    });

    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });

    const res = await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Fires a webhook" }),
    });
    expect(res.status).toBe(201);

    // Outbox seam recorded the mutation…
    expect(outboxStore.entries.length).toBeGreaterThan(0);
    const entry = outboxStore.entries[0];
    expect(entry.resource).toBe("posts");
    expect(entry.event).toBe("create");

    // …and the plugin delivered to the matching endpoint.
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const deliveries = await deliveryStore.list({ tenantId: "__single__" });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].endpointUrl).toBe("https://hooks.test/a");
    expect(deliveries[0].statusCode).toBe(200);
  });

  it("persists through drizzle stores against the declared schema", async () => {
    const { adapter, db } = await createTestDb();
    const outboxStore = createDrizzleOutboxStore({ db, table: declareOutboxTable() });
    const deliveryStore = createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() });
    const fetchFn = fetchOk();

    const app = createApp({
      adapter,
      outbox: { enabledByDefault: true },
      plugins: [
        createWebhookPlugin({ public: true, tenancy: { mode: "single" }, outboxStore,
          endpointStore: createMemoryWebhookEndpointStore(),
          deliveryStore,
          fetchFn: fetchFn as any,
          mode: "async",
          endpoints: [{ id: "ep1", url: "https://hooks.test/b", secret: "s", events: ["*"], enabled: true }],
        }),
      ],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const response = await postsResource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Persisted" }),
    });
    expect(response.status).toBe(201);

    expect(await outboxStore.listDue!()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const deliveries = await deliveryStore.list({ tenantId: "__single__" });
    expect(deliveries).toHaveLength(1);
  });

  it("serves the /webhooks admin routes from the stores", async () => {
    const { adapter } = await createTestDb();
    const endpointStore = createMemoryWebhookEndpointStore();
    const deliveryStore = createMemoryDeliveryStore();
    const fetchFn = fetchOk();

    const app = createApp({
      adapter,
      plugins: [
        createWebhookPlugin({ public: true, tenancy: { mode: "single" }, endpointStore, deliveryStore, outboxStore: createMemoryOutboxStore(), fetchFn: fetchFn as any, mode: "sync" }),
      ],
    });
    const api = app.defineApi({});

    const create = await api.request("/webhooks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://hooks.test/c", secret: "whsec_c", events: ["orders.*"] }),
    });
    expect(create.status).toBe(201);
    const created = await create.json();

    const list = await api.request("/webhooks");
    expect(((await list.json()) as any).data).toHaveLength(1);

    const testRes = await api.request("/webhooks/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://hooks.test/c", secret: "whsec_c" }),
    });
    expect(testRes.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const deliveries = await api.request("/webhooks/deliveries");
    expect(((await deliveries.json()) as any).data).toHaveLength(1);

    const del = await api.request(`/webhooks/${(created as any).data.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect(((await (await api.request("/webhooks")).json()) as any).data).toHaveLength(0);
  });

  it("guards every route with the plugin authorize hook", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      plugins: [createWebhookPlugin({ public: true, tenancy: { mode: "single" }, ...memoryStores(), authorize: async () => false })],
    });
    const api = app.defineApi({});

    expect((await api.request("/webhooks")).status).toBe(403);
    expect(
      (
        await api.request("/webhooks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: "https://x.test", secret: "s" }),
        })
      ).status
    ).toBe(403);
    expect((await api.request("/webhooks/deliveries/clear", { method: "POST" })).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const api = app.defineApi({});
    expect((await api.request("/webhooks")).status).toBe(404);
    expect((await api.request("/webhooks/deliveries")).status).toBe(404);
  });
});

describe("webhook endpoint update route", () => {
  it("PUT/PATCH update in place, secret write-only, tenant-scoped", async () => {
    const { adapter } = await createTestDb();
    const endpointStore = createMemoryWebhookEndpointStore();
    const app = createApp({
      adapter,
      getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
      plugins: [
        createWebhookPlugin({
          authorize: async () => true,
          endpointStore,
          outboxStore: createMemoryOutboxStore(),
          deliveryStore: createMemoryDeliveryStore(),
        }),
      ],
    } as any);
    const api = app.defineApi({});
    const as = (tenant: string) => ({
      headers: { "content-type": "application/json", "x-tenant": tenant },
    });

    const created = await api.request("/webhooks", {
      method: "POST", ...as("tenant-a"),
      body: JSON.stringify({
        id: "wh1", url: "https://hooks.test/a", secret: "s1",
        events: ["posts.create"],
      }),
    });
    expect(created.status).toBe(201);

    // Partial update: url/events change, secret omitted = kept, and
    // the response never carries the secret.
    const updated = await api.request("/webhooks/wh1", {
      method: "PUT", ...as("tenant-a"),
      body: JSON.stringify({ url: "https://hooks.test/b", enabled: false }),
    });
    expect(updated.status).toBe(200);
    const body: any = await updated.json();
    expect(body.data.url).toBe("https://hooks.test/b");
    expect(body.data.enabled).toBe(false);
    expect(body.data.events).toEqual(["posts.create"]);
    expect(body.data.secret).toBeUndefined();
    expect(body.data.hasSecret).toBe(true);
    expect((await endpointStore.get("wh1", { tenantId: "tenant-a" } as any))?.secret).toBe("s1");

    // PATCH rotates the secret; empty secret/url and a blocked url 400.
    expect(
      (await api.request("/webhooks/wh1", {
        method: "PATCH", ...as("tenant-a"),
        body: JSON.stringify({ secret: "s2" }),
      })).status
    ).toBe(200);
    expect((await endpointStore.get("wh1", { tenantId: "tenant-a" } as any))?.secret).toBe("s2");
    for (const bad of [{ secret: "" }, { url: "" }, { url: "http://127.0.0.1/hook" }]) {
      expect(
        (await api.request("/webhooks/wh1", {
          method: "PUT", ...as("tenant-a"), body: JSON.stringify(bad),
        })).status
      ).toBe(400);
    }

    // Missing and cross-tenant endpoints read as 404; tenantId in the
    // body cannot move the endpoint.
    expect(
      (await api.request("/webhooks/nope", {
        method: "PUT", ...as("tenant-a"),
        body: JSON.stringify({ enabled: true }),
      })).status
    ).toBe(404);
    expect(
      (await api.request("/webhooks/wh1", {
        method: "PUT", ...as("tenant-b"),
        body: JSON.stringify({ url: "https://evil.test/x" }),
      })).status
    ).toBe(404);
    const moved = await api.request("/webhooks/wh1", {
      method: "PUT", ...as("tenant-a"),
      body: JSON.stringify({ tenantId: "tenant-b", enabled: true }),
    });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as any).data.tenantId).toBe("tenant-a");
  });
});
