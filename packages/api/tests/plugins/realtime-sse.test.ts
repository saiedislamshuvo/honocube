import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { createEventBus } from "../../src/realtime/event-bus.js";
import { createTestDb, posts } from "../fixtures/db.js";

const tenantOptions = () => ({
  realtime: true as const,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getContext: (c: any) => ({ role: c.req.header("x-role") ?? "reader", secret: "do-not-publish" }),
  tenancy: { resolve: (c: any) => c.req.header("x-tenant")?.split(",").filter(Boolean) },
});
const schema = z.object({ title: z.string().optional(), content: z.string().optional(), tenantId: z.string().optional() });
const post = (resource: any, headers: Record<string, string>, title: string) => resource.request("/", {
  method: "POST",
  headers: { ...headers, "content-type": "application/json", "x-role": "writer" },
  body: JSON.stringify({ title, content: "sensitive", tenantId: headers["x-tenant"] }),
});

async function readEvent(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  expect(decoder.decode((await reader.read()).value)).toContain(": connected");
  const text = decoder.decode((await reader.read()).value);
  return { event: JSON.parse(text.slice(text.indexOf("{"))), cancel: () => reader.cancel() };
}

describe("Realtime EventBus & Server-Sent Events Subsystem", () => {
  it("supports channel filtering and fails closed for tenant subscriptions", () => {
    const bus = createEventBus();
    const postsReceived: any[] = [];
    const allReceived: any[] = [];
    const tenantReceived: any[] = [];
    const multiTenantReceived: any[] = [];
    bus.subscribe("posts", (event) => postsReceived.push(event));
    bus.subscribe("*", (event) => allReceived.push(event));
    bus.subscribe({ resource: "orders", tenantId: "tenant-A" }, (event) => tenantReceived.push(event));
    bus.subscribe({ resource: "orders", tenantIds: ["tenant-A", "tenant-B"], tenantFilterRequired: true }, (event) => multiTenantReceived.push(event));

    bus.publish({ type: "create", resource: "posts", data: { id: 1, title: "First Post" } });
    bus.publish({ type: "create", resource: "users", data: { id: 2, name: "Alice" } });
    bus.publish({ type: "create", resource: "orders", data: { private: true } });
    bus.publish({ type: "create", resource: "orders", tenantId: "tenant-A", tenantIds: ["tenant-A"], data: { id: 6 } });
    bus.publish({ type: "create", resource: "orders", tenantIds: ["tenant-A", "tenant-B"], data: { id: 7 } });
    bus.publish({ type: "create", resource: "orders", tenantId: "tenant-A", tenantIds: ["tenant-A"], tenantBypassed: true, data: { id: 8 } });

    expect(postsReceived).toHaveLength(1);
    expect(allReceived).toHaveLength(6);
    expect(tenantReceived.map((event) => event.data.id)).toEqual([6, 7]);
    expect(multiTenantReceived.map((event) => event.data.id)).toEqual([6, 7]);
  });

  it("does not mount HTTP SSE by default", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema });
    expect((await resource.request("/events")).status).toBe(404);
    expect((await app.defineApi({ posts: resource }).request("/events")).status).toBe(404);
  });

  it("applies resource list access and cannot be bypassed with a forged guard header", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, ...tenantOptions() });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema, roles: { list: ["reader"] },
    });
    const options = { headers: { "x-role": "other", "x-tenant": "tenant-A" } };
    expect((await resource.request("/events", options)).status).toBe(403);
    expect((await resource.request("/events", { ...options, headers: { ...options.headers, "x-honocube-realtime-authorize": "1" } })).status).toBe(403);
    expect((await app.defineApi({ posts: resource }).request("/events?resources=posts", options)).status).toBe(403);
    expect(app.eventBus.subscriberCount()).toBe(0);
  });

  it("denies tenant-bypassed streams instead of granting wildcard access", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, ...tenantOptions(), tenancy: { ...tenantOptions().tenancy, bypass: () => true } });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema });
    expect((await resource.request("/events", { headers: { "x-tenant": "tenant-A" } })).status).toBe(403);
    expect((await app.defineApi({ posts: resource }).request("/events?resources=posts", { headers: { "x-tenant": "tenant-A" } })).status).toBe(403);
  });

  it("delivers only tenant-owned, ids-only mutation events (P0.3/C5)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, ...tenantOptions() });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema,
      fields: { content: { read: (context: any) => context.role === "admin" } },
    });
    const sseRes = await resource.request("/events", { headers: { "x-tenant": "tenant-A" } });
    expect(sseRes.status).toBe(200);

    // The connection comment confirms the subscription is ready before mutation.
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain(": connected");
    const otherCreation = await post(resource, { "x-tenant": "tenant-B" }, "tenant B secret");
    expect(otherCreation.status).toBe(201);
    const ownCreation = await post(resource, { "x-tenant": "tenant-A" }, "tenant A visible");
    expect(ownCreation.status).toBe(201);
    const text = decoder.decode((await reader.read()).value);
    const event = JSON.parse(text.slice(text.indexOf("{")));
    // Ids-only: no record body is projected with the writer's context;
    // clients refetch through detail policy.
    expect(event.data).toBeUndefined();
    expect(event.ids).toHaveLength(1);
    expect(JSON.stringify(event)).not.toContain("tenant A visible");
    expect(event.meta).toBeUndefined();
    expect(event.tenantId).toBe("tenant-A");
    expect(event.tenantIds).toEqual(["tenant-A"]);
    await reader.cancel();
  });

  it("supports array tenant membership without weakening matching", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, ...tenantOptions() });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema });
    const abort = new AbortController();
    const sseRes = await resource.request("/events", { headers: { "x-tenant": "tenant-A,tenant-B" }, signal: abort.signal });
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read();
    app.eventBus.publish({ type: "custom", resource: "posts", data: { private: "missing tenant" } });
    app.eventBus.publish({ type: "custom", resource: "posts", tenantIds: ["tenant-C"], data: { private: true } });
    app.eventBus.publish({ type: "custom", resource: "posts", tenantIds: ["tenant-B"], data: { id: 7 } });
    app.eventBus.publish({ type: "custom", resource: "posts", tenantIds: ["tenant-A", "tenant-B"], data: { id: 8 } });
    const first = JSON.parse(decoder.decode((await reader.read()).value).split("data: ").at(-1)!.trim());
    const second = JSON.parse(decoder.decode((await reader.read()).value).split("data: ").at(-1)!.trim());
    expect(first.data).toEqual({ id: 7 });
    expect(second.data).toEqual({ id: 8 });
    expect(second.tenantId).toBeUndefined();
    abort.abort();
    expect(app.eventBus.subscriberCount()).toBe(0);
  });

  it("authorizes global resources and bounds the explicit system channel", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, ...tenantOptions() });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema });
    const api = app.defineApi({ posts: resource });
    const sseRes = await api.request("/events?resources=posts,system", { headers: { "x-tenant": "tenant-A" } });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read();
    (api as any).broadcast({ type: "custom", resource: "system", tenantId: "tenant-A", data: { message: "Maintenance" } });
    expect(decoder.decode((await reader.read()).value)).toContain("Maintenance");
    await reader.cancel();
    expect((await api.request("/events?resources=posts", { headers: { "x-tenant": "" } })).status).toBe(400);
    expect((await api.request("/events?resources=system", { headers: { "x-tenant": "tenant-A" } })).status).toBe(404);
    expect((await api.request("/events?resources=nope", { headers: { "x-tenant": "tenant-A" } })).status).toBe(404);
  });

  it("isolates global resource mutations and emits ids only (P0.3/C5)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter, ...tenantOptions(),
      getContext: (c: any) => ({ role: "reader", fieldAdmin: c.req.header("x-field-admin") === "yes" }),
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema,
      fields: { content: { read: (context: any) => context.fieldAdmin === true } },
    });
    const api = app.defineApi({ posts: resource });
    const sseRes = await api.request("/events?resources=posts&type=create", { headers: { "x-tenant": "tenant-A" } });
    const reader = sseRes.body!.getReader();
    await reader.read();
    await post(resource, { "x-tenant": "tenant-B" }, "not for subscriber");
    await post(resource, { "x-tenant": "tenant-A" }, "visible through global stream");
    const text = new TextDecoder().decode((await reader.read()).value);
    const event = JSON.parse(text.slice(text.indexOf("{")));
    expect(event.data).toBeUndefined();
    expect(event.ids).toHaveLength(1);
    expect(JSON.stringify(event)).not.toContain("visible through global stream");
    expect(event.meta).toBeUndefined();
    await reader.cancel();
  });

  it("keeps explicitly enabled public no-tenancy streams and custom broadcasts", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, realtime: true });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema, tenancy: false });
    const api = app.defineApi({ posts: resource });
    const sseRes = await api.request("/events?resources=posts,system");
    const pending = readEvent(sseRes);
    await post(resource, { "x-tenant": "" }, "public post");
    const { event, cancel } = await pending;
    expect(event.data).toBeUndefined();
    expect(event.ids).toHaveLength(1);
    await cancel();
    const streaming = await api.request("/events?resources=posts,system");
    const reader = streaming.body!.getReader();
    await reader.read();
    (api as any).broadcast({ type: "custom", resource: "system", data: { message: "public custom" } });
    const data = await reader.read();
    expect(new TextDecoder().decode(data.value)).toContain("public custom");
    await reader.cancel();
  });
});
