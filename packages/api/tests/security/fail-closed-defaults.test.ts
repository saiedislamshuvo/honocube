import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
import { createAuditPlugin } from "../../../audit/src/index.js";
import { createMemoryAuditLogStore } from "../../../audit/src/store.js";
import {
  createWebhookPlugin,
  createMemoryOutboxStore,
  createMemoryDeliveryStore,
  createMemoryWebhookEndpointStore,
} from "../../../webhooks/src/index.js";
import { createCurrencyPlugin, createCurrencyManager } from "../../../currency/src/index.js";

/**
 * Phase 2 (epic #384): fail-closed access defaults.
 * "Not configured" must mean "denied", never "public".
 */
describe("fail-closed access defaults", () => {
  const validator = z.object({ title: z.string(), price: z.number().optional() });

  it("denies every operation on a resource with no policy", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ name: "posts", table: posts, validator });

    expect((await resource.request("/")).status).toBe(403);
    expect(
      (
        await resource.request("/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "x" }),
        })
      ).status
    ).toBe(403);
    expect((await resource.request("/1")).status).toBe(403);
    expect((await resource.request("/1", { method: "DELETE" })).status).toBe(403);
  });

  it("allows a resource that explicitly sets public: true", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ name: "posts", table: posts, validator, public: true });

    const created = await resource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "open" }),
    });
    expect(created.status).toBe(201);
    expect((await resource.request("/")).status).toBe(200);
  });

  it("a roles map covering only one action does not open the others", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      getContext: () => ({ role: "admin" }),
    } as any);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      methods: ["list", "aggregate"],
      roles: { aggregate: ["admin"] },
    } as any);

    expect((await resource.request("/")).status).toBe(403);
    expect((await resource.request("/aggregate")).status).toBe(200);
  });

  it("custom actions go through checkAccess; public action opt-in works", async () => {
    const { adapter } = await createTestDb();
    let role = "viewer";
    const app = createApp({ adapter, getContext: () => ({ role }) } as any);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      actions: [
        { path: "/ping", method: "post", handler: () => ({ pong: true }) },
        { path: "/open", method: "post", public: true, handler: () => ({ open: true }) },
        { path: "/admin-only", method: "post", roles: ["admin"], handler: () => ({ ok: true }) },
      ],
    } as any);

    expect((await resource.request("/ping", { method: "POST" })).status).toBe(403);
    expect((await resource.request("/open", { method: "POST" })).status).toBe(200);
    expect((await resource.request("/admin-only", { method: "POST" })).status).toBe(403);
    role = "admin";
    // Action roles pass, but the resource itself still has no policy for
    // "create" — fail-closed applies to the mapped operation too.
    expect((await resource.request("/admin-only", { method: "POST" })).status).toBe(403);
  });

  it("plugin admin routes deny when authorize is omitted; tenant comes from context only", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();
    await store.record({
      resource: "posts",
      recordId: "1",
      action: "create",
      tenantId: "tenant-a",
      timestamp: new Date().toISOString(),
    } as any);
    await store.record({
      resource: "posts",
      recordId: "2",
      action: "create",
      tenantId: "tenant-b",
      timestamp: new Date().toISOString(),
    } as any);

    const closed = createApp({ adapter, plugins: [createAuditPlugin({ store })] });
    const closedApi = closed.defineApi({
      posts: closed.defineResource({ name: "posts", table: posts, validator, public: true }),
    });
    expect((await closedApi.request("/audit-logs")).status).toBe(403);

    const open = createApp({
      adapter,
      getContext: () => ({ tenantId: "tenant-a" }),
      plugins: [createAuditPlugin({ store, authorize: async () => true })],
    } as any);
    const openApi = open.defineApi({
      posts: open.defineResource({ name: "posts", table: posts, validator, public: true }),
    });
    // Query tenantId must be ignored: only the resolved tenant's entries.
    const res = await openApi.request("/audit-logs?tenantId=tenant-b");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].tenantId).toBe("tenant-a");
  });

  it("webhook secrets are never returned; currency routes deny without authorize", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      plugins: [
        createWebhookPlugin({
          authorize: async () => true,
          tenancy: { mode: "single" },
          endpointStore: createMemoryWebhookEndpointStore(),
          outboxStore: createMemoryOutboxStore(),
          deliveryStore: createMemoryDeliveryStore(),
        }),
        createCurrencyPlugin({ scope: "global", manager: createCurrencyManager() }),
      ],
    });
    const api = app.defineApi({
      posts: app.defineResource({ name: "posts", table: posts, validator, public: true }),
    });

    const created = await api.request("/webhooks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/hook", secret: "s3cr3t-value" }),
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.data.secret).toBeUndefined();
    expect(createdBody.data.hasSecret).toBe(true);

    const list = await api.request("/webhooks");
    const listBody = await list.json();
    expect(JSON.stringify(listBody)).not.toContain("s3cr3t-value");

    const detail = await api.request(`/webhooks/${createdBody.data.id}`);
    expect(JSON.stringify(await detail.json())).not.toContain("s3cr3t-value");

    expect((await api.request("/currencies")).status).toBe(403);
  });

  it("docs/spec are opt-in and authenticated; hidden/FLAC fields stripped from spec", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), price: z.number().optional() }),
      public: true,
      hidden: ["price"],
      fields: { content: { read: ["admin"], write: false } },
      filter: { allow: ["status", "price"] },
      search: { fields: ["title", "price"] },
    } as any);

    const noDocs = app.defineApi({ posts: resource });
    expect((await noDocs.request("/openapi.json")).status).toBe(404);
    expect((await noDocs.request("/docs")).status).toBe(404);

    const unauthenticated = app.defineApi({ posts: resource }, { docs: true });
    expect((await unauthenticated.request("/openapi.json")).status).toBe(403);
    expect((await unauthenticated.request("/docs")).status).toBe(403);

    const authorized = app.defineApi(
      { posts: resource },
      { docs: { authorize: async () => true } }
    );
    const specRes = await authorized.request("/openapi.json");
    expect(specRes.status).toBe(200);
    const spec = await specRes.json();
    const post = spec.components.schemas.Post;
    expect(post.properties.price).toBeUndefined();
    expect(post.properties.content).toBeUndefined();
    expect(post.properties.title).toBeDefined();
    expect(spec.components.schemas.PostCreate.properties.price).toBeUndefined();
    expect(JSON.stringify(spec.paths["/posts"].get.parameters)).not.toContain("price");
  });

  it("hidden fields cannot be probed via list filter/sort or aggregate", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
      hidden: ["price"],
      methods: ["list", "create", "aggregate"],
      filter: { allow: ["title", "price"] },
      aggregate: { allowedFields: ["price"], allowedGroupBy: ["price", "status"] },
    } as any);

    await resource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "a", price: 10 }),
    });
    await resource.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "b", price: 99 }),
    });

    // Filter on hidden field is ignored (not applied): both rows return.
    const filtered = await (await resource.request("/?price=10")).json();
    expect(filtered.data).toHaveLength(2);
    expect(filtered.data[0].price).toBeUndefined();

    expect((await resource.request("/?sort=price")).status).toBe(403);
    expect((await resource.request("/aggregate?metrics=sum:price")).status).toBe(403);
    expect((await resource.request("/aggregate?groupBy=price")).status).toBe(403);
    expect((await resource.request("/aggregate?price=10")).status).toBe(200);
    const agg = await (await resource.request("/aggregate?price=10")).json();
    expect(agg.data.count).toBe(2);
  });
});
