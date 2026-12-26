import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { realtimeStreamResponse } from "../../src/events/stream.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.3 / C5: SSE events are ids-only. The writer's context never projects
// a record body for subscribers; clients refetch through detail policy.
// Streams mount only when list/detail is enabled, subscribers are capped,
// and slow consumers are dropped instead of buffering unboundedly.
describe("projection: SSE ids-only events (C5)", () => {
  const validator = z.object({
    title: z.string().optional(),
    content: z.string().optional(),
  });
  const json = (method: string, body: any, headers: any = {}) => ({
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

  function realtimeApp(adapter: any, extra: any = {}) {
    return createApp({
      adapter,
      realtime: true,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      getContext: (c: any) => ({ role: c.req.header("x-role") ?? "user" }),
      ...extra,
    } as any);
  }

  it("mutation events carry ids only, even when the writer can read FLAC fields", async () => {
    const { adapter } = await createTestDb();
    const app = realtimeApp(adapter);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
      hidden: ["content"],
      fields: { title: { read: ["admin"] } },
    } as any);
    const events: any[] = [];
    (app as any).eventBus.subscribe({ resource: "posts" }, (e: any) => events.push(e));

    const created = await resource.request("/", json("POST",
      { title: "admin-only title", content: "TOPSECRET" }, { "x-role": "admin" }));
    expect(created.status).toBe(201);
    const createdBody: any = await created.json();

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("create");
    expect(events[0].ids).toEqual([createdBody.data.id]);
    expect(events[0].data).toBeUndefined();
    expect(JSON.stringify(events[0])).not.toContain("TOPSECRET");
    expect(JSON.stringify(events[0])).not.toContain("admin-only title");
  });

  it("batch-update events carry ids only, not the shared patch", async () => {
    const { adapter } = await createTestDb();
    const app = realtimeApp(adapter);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
      hidden: ["content"],
      methods: ["list", "detail", "create", "update", "delete", "batch-update"],
    } as any);
    const row: any = await adapter.insert(posts, { title: "t", content: "TOPSECRET" });
    const events: any[] = [];
    (app as any).eventBus.subscribe({ resource: "posts" }, (e: any) => events.push(e));

    const res = await resource.request("/batch-update", json("PATCH",
      { ids: [row.id], data: { title: "t2", content: "PATCHSECRET" } }));
    expect(res.status).toBe(200);
    // Hidden fields are system-only on write: the patch cannot set it.
    const after: any = await adapter.findFirst(posts, {
      where: (c: any, { eq }: any) => eq(c.id, row.id),
    });
    expect(after.title).toBe("t2");
    expect(after.content).toBe("TOPSECRET");
    expect(events).toHaveLength(1);
    expect(events[0].ids).toEqual([row.id]);
    expect(events[0].data).toBeUndefined();
    expect(JSON.stringify(events[0])).not.toContain("PATCHSECRET");
  });

  it("events route does not mount when neither list nor detail is enabled", async () => {
    const { adapter } = await createTestDb();
    const app = realtimeApp(adapter);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
      methods: ["create", "update", "delete"],
    } as any);
    expect((await resource.request("/events")).status).toBe(404);
    const api = app.defineApi({ posts: resource });
    expect((await api.request("/events?resources=posts")).status).toBe(404);
  });

  it("detail-only resource mounts events and authorizes via detail", async () => {
    const { adapter } = await createTestDb();
    const app = realtimeApp(adapter);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      methods: ["detail"],
      roles: { detail: ["reader"] },
    } as any);
    expect((await resource.request("/events", { headers: { "x-role": "reader" } })).status).toBe(200);
    expect((await resource.request("/events", { headers: { "x-role": "other" } })).status).toBe(403);
  });

  it("subscriber cap rejects new streams with 503", async () => {
    const { adapter } = await createTestDb();
    const app = realtimeApp(adapter, { realtime: { enabled: true, maxSubscribers: 1 } });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
    } as any);
    const first = await resource.request("/events");
    expect(first.status).toBe(200);
    const reader = first.body!.getReader();
    await reader.read(); // connected comment => subscription registered
    const second = await resource.request("/events");
    expect(second.status).toBe(503);
    await reader.cancel();
  });

  it("stream drops a slow consumer instead of buffering unboundedly", async () => {
    let send: ((event: any) => void) | undefined;
    const c: any = { req: { raw: { signal: new AbortController().signal } } };
    const res = realtimeStreamResponse(c, (s) => {
      send = s;
      return () => {};
    }, 60_000, { maxBufferedEvents: 5 });
    // Never read the body: buffer fills, stream must terminate itself.
    for (let i = 0; i < 50; i++) send!({ type: "update", resource: "posts", ids: [i] });
    const text = await res.text();
    expect(text).toContain(": connected");
    // Bounded: far fewer than 50 frames were retained.
    expect(text.split("data:").length - 1).toBeLessThanOrEqual(6);
  });

  it("stream closes when periodic re-auth fails", async () => {
    vi.useFakeTimers();
    try {
      let unsubscribed = false;
      const c: any = { req: { raw: { signal: new AbortController().signal } } };
      const res = realtimeStreamResponse(c, () => () => { unsubscribed = true; }, 60_000, {
        reauthIntervalMs: 1000,
        reauthorize: async () => false,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain(": connected");
      await vi.advanceTimersByTimeAsync(1000);
      const next = await reader.read();
      expect(next.done).toBe(true);
      expect(unsubscribed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
