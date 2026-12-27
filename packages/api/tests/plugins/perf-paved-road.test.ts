import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createEventBus } from "../../src/events/event-bus.js";
import { eventFrame, realtimeStreamResponse } from "../../src/events/stream.js";
import { resolveAppContext } from "../../src/policy/request-context.js";
import { canMemoised } from "../../src/policy/auth-permission.js";
import { getUserRoles } from "../../src/policy/roles.js";
import { generateOpenApiSpec } from "../../src/http/spec.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";

const validator = z.object({
  title: z.string(),
  content: z.string().optional(),
  slug: z.string().optional(),
  status: z.string().optional(),
  price: z.number().optional(),
});

function countSpy(adapter: any) {
  const state = { calls: 0 };
  const original = adapter.count.bind(adapter);
  adapter.count = async (...args: any[]) => { state.calls++; return original(...args); };
  return state;
}

async function seedPosts(adapter: any, n: number) {
  for (let i = 1; i <= n; i++) await adapter.insert(posts, { title: `p${i}`, slug: `s${i}`, price: i });
}

describe("perf paved road A: count opt-out", () => {
  it("offset: ?total=false skips COUNT, omits total/totalPages, proves hasNext", async () => {
    const { adapter } = await createTestDb();
    await seedPosts(adapter, 5);
    const counts = countSpy(adapter);
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator, methods: ["list"] });

    const withTotal = await (await resource.request("/?limit=2&page=1")).json();
    expect(withTotal.meta).toMatchObject({ total: 5, page: 1, limit: 2, totalPages: 3 });
    expect(counts.calls).toBe(1);

    const page1 = await (await resource.request("/?limit=2&page=1&total=false")).json();
    expect(page1.data).toHaveLength(2);
    expect(page1.meta).toEqual({ page: 1, limit: 2, hasNext: true, hasPrev: false });
    expect("total" in page1.meta).toBe(false);
    expect("totalPages" in page1.meta).toBe(false);

    const page3 = await (await resource.request("/?limit=2&page=3&total=false")).json();
    expect(page3.data).toHaveLength(1);
    expect(page3.meta).toEqual({ page: 3, limit: 2, hasNext: false, hasPrev: true });

    const beyond = await (await resource.request("/?limit=2&page=9&total=false")).json();
    expect(beyond.data).toEqual([]);
    expect(beyond.meta.hasNext).toBe(false);
    expect(counts.calls).toBe(1); // no COUNT ran for any no-total request

    const invalid = await resource.request("/?total=banana");
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe("INVALID_PAGINATION");
  });

  it("pagination.total='never' cannot be re-enabled by ?total=true; bad config throws", async () => {
    const { adapter } = await createTestDb();
    await seedPosts(adapter, 3);
    const counts = countSpy(adapter);
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["list"], pagination: { total: "never" } });

    const res = await (await resource.request("/?limit=2&total=true")).json();
    expect(res.meta).toEqual({ page: 1, limit: 2, hasNext: true, hasPrev: false });
    expect(counts.calls).toBe(0);

    expect(() => app.defineResource({ public: true, name: "bad", table: posts, validator,
      pagination: { total: "sometimes" as any } })).toThrow(/pagination\.total/);
  });

  it("cursor: no-total meta shape and empty-page honesty", async () => {
    const { adapter } = await createTestDb();
    await seedPosts(adapter, 5);
    const counts = countSpy(adapter);
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["list"], pagination: { type: "cursor" } });

    const p1 = await (await resource.request("/?limit=2&total=false")).json();
    expect(p1.meta.total).toBeUndefined();
    expect(p1.meta).toMatchObject({ limit: 2, hasNext: true, hasPrev: false, prevCursor: null });
    expect(typeof p1.meta.nextCursor).toBe("string");
    expect(counts.calls).toBe(0);

    // Walk to the end, then one step past it: the empty page must not
    // claim a previous page the limit+1 fetch did not prove.
    const p2 = await (await resource.request(`/?limit=2&total=false&after=${p1.meta.nextCursor}`)).json();
    const p3 = await (await resource.request(`/?limit=2&total=false&after=${p2.meta.nextCursor}`)).json();
    expect(p3.data).toHaveLength(1);
    expect(p3.meta.hasNext).toBe(false);
    const lastCursor = Buffer.from(JSON.stringify({ id: p3.data[0].id })).toString("base64url");
    const empty = await (await resource.request(`/?limit=2&total=false&after=${lastCursor}`)).json();
    expect(empty.data).toEqual([]);
    expect(empty.meta).toMatchObject({ hasNext: false, hasPrev: false, nextCursor: null, prevCursor: null });

    // Backward past the start is equally honest (and in total mode too).
    const firstCursor = Buffer.from(JSON.stringify({ id: 9999 })).toString("base64url");
    const emptyBack = await (await resource.request(`/?limit=2&before=${firstCursor}`)).json();
    expect(emptyBack.data).toEqual([]);
    expect(emptyBack.meta).toMatchObject({ total: 5, hasNext: false, hasPrev: false });
  });

  it("ranked + relation: no-total runs no total count; local count only when append needs it", async () => {
    const { client, adapter } = await createTestDb();
    const counts = countSpy(adapter);
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      relations: { many: [{ name: "comments", table: comments, foreignKey: "postId",
        referenceKey: "id", search: ["content"],
        schema: z.object({ author: z.string(), content: z.string() }) }] },
      search: { fields: ["title", "content"], relations: ["comments"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks", weights: { title: 5, content: 1 } } },
    });
    const relationOnly: any = await adapter.insert(posts, { title: "plain", content: "plain" });
    await adapter.insert(comments, { postId: relationOnly.id, author: "x", content: "alpha discussion" });
    const strong: any = await adapter.insert(posts, { title: "alpha alpha", content: "alpha" });
    const weak: any = await adapter.insert(posts, { title: "other", content: "alpha" });
    await client.execute(`CREATE VIRTUAL TABLE posts_fts USING fts5(title, content)`);
    for (const [id, title, content] of [
      [relationOnly.id, "plain", "plain"], [strong.id, "alpha alpha", "alpha"], [weak.id, "other", "alpha"],
    ] as const) {
      await client.execute({ sql: `INSERT INTO posts_fts(rowid, title, content) VALUES (?, ?, ?)`, args: [id, title, content] });
    }

    counts.calls = 0;
    const page1 = await (await resource.request("/?q=alpha&limit=2&page=1&total=false")).json();
    expect(page1.data.map((r: any) => r.id)).toEqual([strong.id, weak.id]);
    expect(page1.meta).toEqual({ page: 1, limit: 2, hasNext: true, hasPrev: false });
    // Exactly one count: the local one the relation append needed to
    // prove/disprove the extra row. No total count.
    expect(counts.calls).toBe(1);

    const page2 = await (await resource.request("/?q=alpha&limit=2&page=2&total=false")).json();
    expect(page2.data.map((r: any) => r.id)).toEqual([relationOnly.id]);
    expect(page2.meta.hasNext).toBe(false);
  });

  it("ranked full local window skips every count in no-total mode; FTS fallback too", async () => {
    const { client, adapter } = await createTestDb();
    const counts = countSpy(adapter);
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({ public: true, name: "posts", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title", "content"], strategy: "fts5",
        virtualTable: { tableName: "posts_fts", sync: "hooks" } },
    });
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) {
      const p: any = await adapter.insert(posts, { title: `alpha ${i}`, content: "x" });
      ids.push(p.id);
    }
    await client.execute(`CREATE VIRTUAL TABLE posts_fts USING fts5(title, content)`);
    for (const id of ids) {
      await client.execute({ sql: `INSERT INTO posts_fts(rowid, title, content) VALUES (?, ?, ?)`, args: [id, "alpha", "x"] });
    }
    counts.calls = 0;
    const res = await (await resource.request("/?q=alpha&limit=2&total=false")).json();
    expect(res.data).toHaveLength(2);
    expect(res.meta.hasNext).toBe(true);
    expect(res.meta.total).toBeUndefined();
    expect(counts.calls).toBe(0);

    // FTS failure -> LIKE fallback, still no count in no-total mode.
    const fallback = defineResource({ public: true, name: "fallback", queryKey: "posts",
      table: posts, validator, methods: ["list"],
      search: { fields: ["title"], strategy: "fts5",
        virtualTable: { tableName: "missing_fts", sync: "hooks" } },
    });
    const fb = await (await fallback.request("/?q=alpha&limit=2&total=false")).json();
    expect(fb.data).toHaveLength(2);
    expect(fb.meta.total).toBeUndefined();
    expect(fb.meta.hasNext).toBe(true);
    expect(counts.calls).toBe(0);
  });

  it("OpenAPI: PaginationMeta total not required; total query param advertised unless never", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const postsRes = app.defineResource({ public: true, name: "posts", table: posts, validator, methods: ["list"] });
    const neverRes = app.defineResource({ public: true, name: "never", table: posts, validator,
      methods: ["list"], pagination: { total: "never" } });
    const spec = generateOpenApiSpec({ posts: postsRes as any, never: neverRes as any });
    expect(spec.components?.schemas?.PaginationMeta?.required ?? spec.schemas?.PaginationMeta?.required)
      .toEqual(["limit"]);
    const paramsOf = (path: string) => spec.paths[path].get.parameters.map((p: any) => p.name);
    expect(paramsOf("/posts")).toContain("total");
    expect(paramsOf("/never")).not.toContain("total");
  });
});

describe("perf paved road A: capability memoisation", () => {
  it("list-100: getContext and getRole each run once; function FLAC stays per-row", async () => {
    const { client, adapter } = await createTestDb();
    const values = Array.from({ length: 100 }, (_, i) => `('t${i}','c${i}','s${i}','draft',${i})`).join(",");
    await client.execute(`INSERT INTO posts (title, content, slug, status, price) VALUES ${values}`);
    let getContextCalls = 0;
    let getRoleCalls = 0;
    let functionRuleCalls = 0;
    const app = createApp({
      adapter,
      getContext: async () => { getContextCalls++; return { role: "viewer", userId: 1 }; },
      auth: { getRole: async () => { getRoleCalls++; return ["viewer"]; } },
    } as any);
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["list"],
      fields: {
        slug: { read: ["admin"] },
        status: { read: false },
        content: { read: (_ctx: any, record: any) => { if (record) functionRuleCalls++; return record?.price % 2 === 0; } },
      },
    } as any);

    const res = await (await resource.request("/?limit=100")).json();
    expect(res.data).toHaveLength(100);
    expect(getContextCalls).toBe(1);
    expect(getRoleCalls).toBeLessThanOrEqual(1);
    expect(functionRuleCalls).toBe(100);
    for (const row of res.data) {
      expect(row.slug).toBeUndefined();
      expect(row.status).toBeUndefined();
      expect("content" in row).toBe(row.price % 2 === 0);
    }

    // A fresh request re-reads capabilities (request-start snapshot).
    await (await resource.request("/?limit=1")).json();
    expect(getContextCalls).toBe(2);
    expect(getRoleCalls).toBe(2);
  });

  it("global /events across 3 resources resolves getContext once (was 3)", async () => {
    const { adapter } = await createTestDb();
    let getContextCalls = 0;
    const app = createApp({
      adapter, realtime: true,
      getContext: () => { getContextCalls++; return { role: "reader" }; },
    } as any);
    const a = app.defineResource({ public: true, name: "a", table: posts, validator, methods: ["list"] });
    const b = app.defineResource({ public: true, name: "b", table: posts, validator, methods: ["list"] });
    const cRes = app.defineResource({ public: true, name: "c", table: posts, validator, methods: ["list"] });
    const api = app.defineApi({ a, b, c: cRes });
    const res = await api.request("/events?resources=a,b,c");
    expect(res.status).toBe(200);
    expect(getContextCalls).toBe(1);
    await res.body!.cancel();
  });

  it("custom action and import executor share the request snapshot", async () => {
    const { adapter } = await createTestDb();
    let getContextCalls = 0;
    const seen: any[] = [];
    const importPlugin = {
      name: "fake-import", apiVersion: 1, register() {},
      importSheetFor: () => ({ resource: "posts", lookupBy: "title" }),
      importExecutor: async (ctx: any) => {
        seen.push(await ctx.getContext(ctx.c), await ctx.getContext(ctx.c), await ctx.getContext(ctx.c));
        return ctx.c.json({ success: true });
      },
    };
    const app = createApp({
      adapter,
      getContext: () => { getContextCalls++; return { role: "admin", marker: getContextCalls }; },
      plugins: [importPlugin],
    } as any);
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["list", "import"],
      actions: [{ path: "/actions/who", method: "get", public: true,
        handler: (_c: any, appContext: any) => { seen.push(appContext); return { ok: true }; } }],
    } as any);

    expect((await resource.request("/actions/who")).status).toBe(200);
    expect(getContextCalls).toBe(1);
    expect((await resource.request("/import", { method: "POST",
      headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(200);
    expect(getContextCalls).toBe(2); // one per request, not one per ask
    expect(seen[1]).toBe(seen[2]);
    expect(seen[2]).toBe(seen[3]);
  });

  it("adapter factory resolves once per request", async () => {
    const { adapter } = await createTestDb();
    await seedPosts(adapter, 2);
    let factoryCalls = 0;
    const app = createApp({ adapter: () => { factoryCalls++; return adapter; } } as any);
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["list", "detail"] });
    await (await resource.request("/?limit=2")).json();
    expect(factoryCalls).toBe(1);
    await (await resource.request("/?limit=2")).json();
    expect(factoryCalls).toBe(2);
  });

  it("rejections are not cached: getContext, getRole, can", async () => {
    // getContext: first resolution rejects, retry succeeds, then memoised.
    let attempts = 0;
    const fakeC: any = { vars: new Map(),
      get(k: any) { return this.vars.get(k); }, set(k: any, v: any) { this.vars.set(k, v); } };
    const globalConfig = { getContext: async () => {
      attempts++;
      if (attempts === 1) throw new Error("boom");
      return { role: "admin" };
    } };
    await expect(resolveAppContext(fakeC, globalConfig)).rejects.toThrow("boom");
    await expect(resolveAppContext(fakeC, globalConfig)).resolves.toEqual({ role: "admin" });
    await expect(resolveAppContext(fakeC, globalConfig)).resolves.toEqual({ role: "admin" });
    expect(attempts).toBe(2);
    expect(fakeC.get("appContext")).toEqual({ role: "admin" });

    // getRole
    let roleAttempts = 0;
    const roleGlobal = { auth: { getRole: async () => {
      roleAttempts++;
      if (roleAttempts === 1) throw new Error("nope");
      return ["admin"];
    } } };
    const ctx = { userId: 1 };
    await expect(getUserRoles(roleGlobal, ctx)).rejects.toThrow("nope");
    await expect(getUserRoles(roleGlobal, ctx)).resolves.toEqual(["admin"]);
    await expect(getUserRoles(roleGlobal, ctx)).resolves.toEqual(["admin"]);
    expect(roleAttempts).toBe(2);

    // can: record-independent memoised, record calls never memoised.
    let canCalls = 0;
    const auth = { can: async (_ctx: any, _perm: string, record?: any) => {
      canCalls++;
      if (canCalls === 1) throw new Error("denied-engine-down");
      return record ? record.ok === true : true;
    } };
    await expect(canMemoised(auth, ctx, "posts.list", undefined)).rejects.toThrow("denied-engine-down");
    await expect(canMemoised(auth, ctx, "posts.list", undefined)).resolves.toBe(true);
    await expect(canMemoised(auth, ctx, "posts.list", undefined)).resolves.toBe(true);
    expect(canCalls).toBe(2);
    await expect(canMemoised(auth, ctx, "posts.list", { ok: false })).resolves.toBe(false);
    await expect(canMemoised(auth, ctx, "posts.list", { ok: true })).resolves.toBe(true);
    expect(canCalls).toBe(4);
  });

  it("batch-create write FLAC: record-independent rule evaluated once per batch", async () => {
    const { adapter } = await createTestDb();
    let getRoleCalls = 0;
    const app = createApp({
      adapter,
      getContext: () => ({ role: "viewer" }),
      auth: { getRole: async () => { getRoleCalls++; return ["viewer"]; } },
    } as any);
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator,
      methods: ["batch-create", "list"],
      fields: { slug: { write: ["admin"] } },
    } as any);
    const res = await resource.request("/batch-create", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: [
        { title: "a", slug: "x" }, { title: "b", slug: "y" }, { title: "c", slug: "z" },
      ] }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.map((r: any) => r.slug ?? null)).toEqual([null, null, null]);
    expect(getRoleCalls).toBeLessThanOrEqual(1);
  });
});

describe("perf paved road A: SSE serialise-once + bus index", () => {
  it("eventFrame is byte-identical and serialises a shared event once", async () => {
    const event = { id: "evt_1", type: "update", resource: "posts", ids: [1, 2], tenantId: "t1" };
    expect(eventFrame(event)).toBe(`data: ${JSON.stringify(event)}\n\n`);

    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const senders: Array<(e: any) => void> = [];
      const readers: any[] = [];
      for (let i = 0; i < 5; i++) {
        const fakeC: any = { req: { raw: { signal: new AbortController().signal } } };
        const res = realtimeStreamResponse(fakeC, (send) => { senders.push(send); return () => {}; }, 60000);
        readers.push(res.body!.getReader());
      }
      await new Promise((r) => setTimeout(r, 10));
      stringify.mockClear();
      const shared = { id: "evt_2", type: "create", resource: "posts", ids: [9] };
      for (const send of senders) send(shared);
      expect(stringify).toHaveBeenCalledTimes(1);
      const decoder = new TextDecoder();
      for (const reader of readers) {
        const first = decoder.decode((await reader.read()).value);
        expect(first).toContain(": connected");
        const frame = decoder.decode((await reader.read()).value);
        expect(frame).toBe(`data: ${JSON.stringify(shared)}\n\n`);
        await reader.cancel();
      }
    } finally {
      stringify.mockRestore();
    }
  });

  it("bus: wildcard, array, type and tenant matching stay exact; unsubscribe works", () => {
    const bus = createEventBus();
    const got: Record<string, any[]> = { posts: [], all: [], tenant: [], typed: [], none: [], multi: [] };
    const unsubPosts = bus.subscribe("posts", (e) => got.posts.push(e.ids?.[0]));
    bus.subscribe("*", (e) => got.all.push(e.ids?.[0]));
    bus.subscribe({ resource: "orders", tenantId: "t1" }, (e) => got.tenant.push(e.ids?.[0]));
    bus.subscribe({ resource: ["posts", "orders"], type: ["create"] }, (e) => got.multi.push(e.ids?.[0]));
    bus.subscribe({ type: "delete" }, (e) => got.typed.push(e.ids?.[0]));
    bus.subscribe({ resource: [] }, (e) => got.none.push(e.ids?.[0]));
    expect(bus.subscriberCount()).toBe(6);

    bus.publish({ type: "create", resource: "posts", ids: [1] });
    bus.publish({ type: "delete", resource: "posts", ids: [2] });
    bus.publish({ type: "create", resource: "orders", ids: [3] }); // no tenant: fail closed
    bus.publish({ type: "create", resource: "orders", tenantId: "t2", tenantIds: ["t2"], ids: [4] });
    bus.publish({ type: "create", resource: "orders", tenantId: "t1", tenantIds: ["t1", "t2"], ids: [5] });
    bus.publish({ type: "create", resource: "orders", tenantId: "t1", tenantIds: ["t1"], tenantBypassed: true, ids: [6] });

    expect(got.posts).toEqual([1, 2]);
    expect(got.all).toEqual([1, 2, 3, 4, 5, 6]);
    expect(got.tenant).toEqual([5]);
    expect(got.multi).toEqual([1, 3, 4, 5, 6]);
    expect(got.typed).toEqual([2]);
    expect(got.none).toEqual([]);

    unsubPosts();
    unsubPosts(); // idempotent
    expect(bus.subscriberCount()).toBe(5);
    bus.publish({ type: "create", resource: "posts", ids: [7] });
    expect(got.posts).toEqual([1, 2]);
    expect(got.all).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("bus: delivery order is subscription order across buckets", () => {
    const bus = createEventBus();
    const order: string[] = [];
    bus.subscribe("*", () => order.push("wild-1"));
    bus.subscribe("posts", () => order.push("posts-1"));
    bus.subscribe({ resource: ["posts", "orders"] }, () => order.push("multi"));
    bus.subscribe("*", () => order.push("wild-2"));
    bus.subscribe("posts", () => order.push("posts-2"));
    bus.publish({ type: "create", resource: "posts", ids: [1] });
    expect(order).toEqual(["wild-1", "posts-1", "multi", "wild-2", "posts-2"]);
  });
});
