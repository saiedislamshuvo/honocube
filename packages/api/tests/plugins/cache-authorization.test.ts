import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, users } from "../fixtures/db.js";

describe("Detail/slug responses re-authorize current records; not response-cached (issues #326/#341, H11)", () => {
  it("denies a previously cached detail page after the caller loses ownership", async () => {
    const { adapter } = await createTestDb();
    let owner = 1;
    const cache = new Map<string, any>();
    const app = createApp<{ Bindings: Record<string, unknown> }, { ownerId: number; canEdit: boolean }>({
      adapter,
      getContext: () => ({ ownerId: owner, canEdit: false }),
      cache: {
        get: async (key: string) => cache.get(key),
        set: async (key, value) => { cache.set(key, value); },
        delete: async (key) => { cache.delete(key); },
        clear: async (prefix) => { for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key); },
      },
    });

    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), content: z.string().optional() }),
      authorize: (_appContext, action, record?: any) =>
        action !== "detail" || record.authorId === _appContext.ownerId,
      cache: { enabled: true, keyBy: () => "current-user" },
    });

    await adapter.insert(users, { name: "Owner", email: "owner@example.com" });
    await adapter.insert(users, { name: "Other", email: "other@example.com" });
    const post: any = await adapter.insert(posts, {
      title: "Private post",
      authorId: 1,
      content: "classified",
    });

    const allowed = await resource.request(`/${post.id}`);
    expect(allowed.status).toBe(200);
    const allowedBody: any = await allowed.json();
    expect(allowedBody.data.title).toBe("Private post");
    expect(cache.size).toBe(0); // H11: detail responses are not cached

    // Ownership is now held by the other user, so even an already cached page
    // should fail their per-record authorization and NOT return old content.
    owner = 2;
    const stale = await resource.request(`/${post.id}`);
    expect(stale.status).toBe(404); // P0.3/H18: row-authorize failure is 404
    const staleBody: any = await stale.json();
    expect(staleBody.error.code).toBe("NOT_FOUND");
  });

  it("denies a previously cached slug page after ownership changes", async () => {
    const { adapter } = await createTestDb();
    let owner = 1;
    const cache = new Map<string, any>();
    const app = createApp<{ Bindings: Record<string, unknown> }, { ownerId: number; canEdit: boolean }>({
      adapter,
      getContext: () => ({ ownerId: owner, canEdit: false }),
      cache: {
        get: async (key: string) => cache.get(key),
        set: async (key, value) => { cache.set(key, value); },
        delete: async (key) => { cache.delete(key); },
        clear: async (prefix) => { for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key); },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      slugs: ["slug"],
      validator: z.object({ title: z.string(), slug: z.string().optional() }),
      authorize: (_appContext, action, record?: any) =>
        action !== "detail" || record.authorId === _appContext.ownerId,
      cache: { enabled: true, keyBy: () => "current-user" },
    });
    await adapter.insert(users, { name: "Owner", email: "owner@example.com" });
    await adapter.insert(users, { name: "Other", email: "other@example.com" });
    await adapter.insert(posts, { title: "Secret", slug: "secret-post", authorId: 1 });

    expect((await resource.request("/slug/secret-post")).status).toBe(200);
    owner = 2;
    const stale = await resource.request("/slug/secret-post");
    expect(stale.status).toBe(404); // P0.3/H18: row-authorize failure is 404
    expect((await stale.json()).error.code).toBe("NOT_FOUND");
  });

  it("projects sensitive cached fields using the caller's current field policy", async () => {
    const { adapter } = await createTestDb();
    let canReadContent = false;
    const cache = new Map<string, any>();
    const app = createApp<{ Bindings: Record<string, unknown> }, { ownerId: number; canEdit: boolean }>({
      adapter,
      getContext: () => ({ ownerId: 1, canEdit: canReadContent }),
      cache: {
        get: async (key: string) => cache.get(key),
        set: async (key, value) => { cache.set(key, value); },
        delete: async (key) => { cache.delete(key); },
        clear: async (prefix) => { for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key); },
      },
    });

    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), content: z.string().optional() }),
      authorize: () => true,
      fields: {
        content: { read: (appContext: any) => appContext.canEdit ?? false },
      },
      cache: { enabled: true, keyBy: () => "current-user" },
    });

    await adapter.insert(users, { name: "Owner", email: "owner@example.com" });
    const post: any = await adapter.insert(posts, { title: "Sensitive", authorId: 1, content: "classified" });

    const first = await resource.request(`/${post.id}`);
    expect(first.status).toBe(200);
    expect((await first.json()).data.content).toBeUndefined();

    canReadContent = true;
    const next = await resource.request(`/${post.id}`);
    expect(next.status).toBe(200);
    const body: any = await next.json();
    expect(body.data.content).toBe("classified");

    // H11: nothing private is written to the response cache on detail.
    expect(cache.size).toBe(0);
  });

  it("does not authorize a stale cached row after ownership moves to another caller", async () => {
    const { adapter } = await createTestDb();
    const cache = new Map<string, any>();
    const app = createApp<{ Bindings: Record<string, unknown> }, { ownerId: number }>({
      adapter,
      getContext: () => ({ ownerId: 1 }),
      cache: {
        get: async (key: string) => cache.get(key),
        set: async (key, value) => { cache.set(key, value); },
        delete: async (key) => { cache.delete(key); },
        clear: async (prefix) => { for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key); },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string(), content: z.string().optional() }),
      authorize: (context, action, record?: any) =>
        action !== "detail" || record.authorId === context.ownerId,
      cache: { enabled: true, keyBy: () => "owner-1" },
    });

    await adapter.insert(users, { name: "Owner", email: "owner@example.com" });
    await adapter.insert(users, { name: "Other", email: "other@example.com" });
    const post: any = await adapter.insert(posts, { title: "Original", authorId: 1, content: "old" });
    expect((await resource.request(`/${post.id}`)).status).toBe(200);
    expect(cache.size).toBe(0); // H11: detail responses are not cached

    // Simulate an external transfer or admin mutation that does not pass this
    // application's cache invalidator. The old cached record says owner 1.
    await adapter.update(posts, post.id, { authorId: 2, content: "new" });
    const response = await resource.request(`/${post.id}`);
    expect(response.status).toBe(404); // P0.3/H18
    expect((await response.json()).error.code).toBe("NOT_FOUND");
  });
});
