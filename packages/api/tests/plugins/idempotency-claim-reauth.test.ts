import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createMemoryIdempotencyStorage } from "../../src/infra/idempotency.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.2 / H5: atomic claim, authorize before replay, cache 2xx only.
const req = (resource: any, key: string, body: any = { title: "x" }, headers: any = {}) =>
  resource.request("/", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": key, ...headers },
    body: JSON.stringify(body),
  });

describe("idempotency claim + reauth (H5)", () => {
  it("revoked role cannot replay a cached 201", async () => {
    const { adapter } = await createTestDb();
    let role = "admin";
    const app = createApp({
      adapter,
      getContext: () => ({ userId: "u1", role }),
      auth: { getRole: (ctx: any) => ctx.role },
    } as any);
    const resource = app.defineResource({
      name: "posts", table: posts, roles: ["admin"],
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true },
    } as any);
    const first = await req(resource, "k-revoke");
    expect(first.status).toBe(201);
    role = "viewer";
    const replay = await req(resource, "k-revoke");
    expect(replay.status).toBe(403);
    expect(replay.headers.get("Idempotent-Replayed")).toBeNull();
    expect(JSON.stringify(await replay.json())).not.toContain('"title":"x"');
  });

  it("4xx is not cached: grant after 403 lets the same key succeed", async () => {
    const { adapter } = await createTestDb();
    let role = "viewer";
    const app = createApp({
      adapter,
      getContext: () => ({ userId: "u1", role }),
      auth: { getRole: (ctx: any) => ctx.role },
    } as any);
    const resource = app.defineResource({
      name: "posts", table: posts, roles: ["admin"],
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true },
    } as any);
    expect((await req(resource, "k-403")).status).toBe(403);
    role = "admin";
    const second = await req(resource, "k-403");
    expect(second.status).toBe(201);
    expect(second.headers.get("Idempotent-Replayed")).toBeNull();
  });

  it("fingerprint includes If-Match", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true },
    } as any);
    expect((await req(resource, "k-match", { title: "x" }, { "If-Match": '"1"' })).status).toBe(201);
    const second = await req(resource, "k-match", { title: "x" }, { "If-Match": '"2"' });
    expect(second.status).toBe(422);
  });

  it("Set-Cookie is stripped from cached/replayed headers", async () => {
    const { adapter } = await createTestDb();
    const inner: any = createMemoryIdempotencyStorage();
    let cachedHeaders: any;
    const storage = {
      ...inner,
      claim: inner.claim, release: inner.release, get: inner.get,
      complete: async (k: string, t: string, rec: any) => {
        cachedHeaders = rec.response.headers;
        return inner.complete(k, t, rec);
      },
    };
    const app = createApp({
      adapter,
      middleware: [async (c: any, next: any) => { await next(); c.header("Set-Cookie", "session=secret"); }],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true, storage },
    } as any);
    const first = await req(resource, "k-cookie");
    expect(first.status).toBe(201);
    expect(first.headers.get("set-cookie")).toContain("session=secret");
    // The cached copy must not carry the cookie (a replayed Set-Cookie
    // would resurrect another session). Middleware may set a fresh one.
    expect(Object.keys(cachedHeaders).map((k) => k.toLowerCase())).not.toContain("set-cookie");
    const replay = await req(resource, "k-cookie");
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
  });

  it("keys are actor-scoped even without tenancy", async () => {
    const { adapter } = await createTestDb();
    let userId = "A";
    const app = createApp({ adapter, getContext: () => ({ userId }) } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true },
    } as any);
    const a = await req(resource, "shared-key");
    userId = "B";
    const b = await req(resource, "shared-key");
    expect(b.headers.get("Idempotent-Replayed")).toBeNull();
    expect((await b.json()).data.id).not.toBe((await a.json()).data.id);
  });

  it("legacy storage without claim throws at startup unless explicitly allowed", async () => {
    const { adapter } = await createTestDb();
    const legacy = {
      store: new Map(),
      async get(k: string) { return this.store.get(k) ?? null; },
      async set(k: string, v: any) { this.store.set(k, v); },
      async delete(k: string) { this.store.delete(k); },
    };
    const app = createApp({ adapter } as any);
    expect(() =>
      app.defineResource({
        public: true, name: "posts", table: posts,
        validator: z.object({ title: z.string() }),
        idempotency: { enabled: true, storage: legacy },
      } as any)
    ).toThrow(/claim|legacy/i);

    const app2 = createApp({ adapter } as any);
    const resource = app2.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      idempotency: { enabled: true, storage: legacy, allowLegacyStorage: true },
    } as any);
    expect((await req(resource, "k-legacy")).status).toBe(201);
    expect((await req(resource, "k-legacy")).headers.get("Idempotent-Replayed")).toBe("true");
  });

  it("memory claim is atomic and an expired lease can be reclaimed", async () => {
    const storage: any = createMemoryIdempotencyStorage();
    const rec = (token: string, leaseMs: number) => ({
      status: "in_flight", fingerprint: "f", claimToken: token,
      createdAt: Date.now(), expiresAt: Date.now() + leaseMs,
    });
    const [r1, r2] = await Promise.all([
      storage.claim("k", rec("t1", 50)),
      storage.claim("k", rec("t2", 50)),
    ]);
    expect([r1, r2].filter((r: any) => r.acquired)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 70));
    const r3 = await storage.claim("k", rec("t3", 1000));
    expect(r3.acquired).toBe(true);
    // Stale token cannot complete/release the new claim.
    expect(await storage.complete("k", "t1", {
      status: "completed", fingerprint: "f",
      response: { status: 201, body: {} },
      createdAt: Date.now(), expiresAt: Date.now() + 1000,
    })).toBe(false);
    expect(await storage.release("k", "t1")).toBe(false);
    expect(await storage.release("k", "t3")).toBe(true);
  });
});
