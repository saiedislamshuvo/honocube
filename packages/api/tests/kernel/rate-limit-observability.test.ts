import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
import { createKvRateLimitStore, createMemoryMetrics } from "../../src/index.js";

describe("rate limit keyBy/opt-in + observability hooks", () => {
  it("rate limit is opt-in, per-tenant keying, 429 headers, resource can disable inherited", async () => {
    const { adapter } = await createTestDb();
    let tenant = "tenant-a";
    const { defineResource } = createApp({
      adapter,
      runtime: "node-single",
      getContext: () => ({ tenantId: tenant, userId: "u1" }),
      rateLimit: { limit: 2, windowMs: 60_000, keyBy: "tenant" },
    } as any);
    const resource = defineResource({
      public: true, name: "posts", table: posts, methods: ["list"],
      validator: z.object({ title: z.string() }),
    } as any);

    expect((await resource.request("/")).status).toBe(200);
    const second = await resource.request("/");
    expect(second.status).toBe(200);
    expect(second.headers.get("RateLimit-Limit")).toBe("2");
    const third = await resource.request("/");
    expect(third.status).toBe(429);
    expect(third.headers.get("Retry-After")).toBeTruthy();

    // Different tenant = different counter.
    tenant = "tenant-b";
    expect((await resource.request("/")).status).toBe(200);

    // Resource-level enabled:false disables the inherited app limit.
    const open = defineResource({
      public: true, name: "open-posts", table: posts, methods: ["list"],
      rateLimit: { enabled: false, limit: 1 },
      validator: z.object({ title: z.string() }),
    } as any);
    for (let i = 0; i < 4; i++) {
      expect((await open.request("/")).status).toBe(200);
    }
  });

  it("api-key keying hashes the key; KV store counts with TTL", async () => {
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
    };
    const kvStore = createKvRateLimitStore(kv);
    expect((await kvStore.increment("k", 1, 2, 60_000)).allowed).toBe(true);
    expect((await kvStore.increment("k", 1, 2, 60_000)).remaining).toBe(0);
    const denied = await kvStore.increment("k", 1, 2, 60_000);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBeGreaterThan(0);

    const { adapter } = await createTestDb();
    const { defineResource } = createApp({
      adapter, runtime: "node-single",
      rateLimit: { limit: 1, windowMs: 60_000, keyBy: "api-key" },
    } as any);
    const resource = defineResource({
      public: true, name: "posts", table: posts, methods: ["list"],
      validator: z.object({ title: z.string() }),
    } as any);
    const h = { headers: { "x-api-key": "secret-key-1" } };
    expect((await resource.request("/", h)).status).toBe(200);
    expect((await resource.request("/", h)).status).toBe(429);
    expect((await resource.request("/", { headers: { "x-api-key": "secret-key-2" } })).status).toBe(200);
  });

  it("observability emits requestId/timing/status and slow hook; absent = no header", async () => {
    const { adapter } = await createTestDb();
    const metrics = createMemoryMetrics();
    const seen: any[] = [];
    const slow: any[] = [];
    const { defineResource } = createApp({
      adapter,
      observability: {
        slowMs: 0, // everything is "slow" for the test
        log: false,
        onRequest: (o: any) => { seen.push(o); metrics.onRequest(o); },
        onSlowRequest: (o: any) => slow.push(o),
      },
    } as any);
    const resource = defineResource({
      public: true, name: "posts", table: posts, methods: ["list"],
      validator: z.object({ title: z.string() }),
    } as any);

    const res = await resource.request("/", { headers: { "x-request-id": "trace-123" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("trace-123");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ requestId: "trace-123", resource: "posts", method: "GET", status: 200, slow: true });
    expect(typeof seen[0].durationMs).toBe("number");
    expect(slow).toHaveLength(1);
    expect(metrics.snapshot()[0].count).toBe(1);

    // No observability config = no middleware, no header.
    const plain = createApp({ adapter } as any).defineResource({
      public: true, name: "plain-posts", table: posts, methods: ["list"],
      validator: z.object({ title: z.string() }),
    } as any);
    const plainRes = await plain.request("/");
    expect(plainRes.headers.get("x-request-id")).toBeNull();
  });
});
