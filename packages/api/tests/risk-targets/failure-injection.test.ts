import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
import {
  registerAfterCommit, flushAfterCommit, discardAfterCommit,
  createRequestContext, AFTER_COMMIT,
} from "../../src/data/post-commit.js";

/**
 * Risk-target coverage: failure injection. Guard table missing,
 * CAS races, and sink failures must fail in the direction the
 * atomicity contract promises: no partial writes, no orphan outbox
 * rows, audit failure never fails the write it describes.
 */
const json = (method: string, body: any) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Wrap an adapter so it reports batch-driver (D1-like) capabilities. */
function batchDriverLike(adapter: any, overrides: any = {}) {
  return new Proxy(adapter, {
    get(t: any, p: string) {
      if (p in overrides) return overrides[p];
      if (p === "capabilities") return () => ({
        dialect: "sqlite", driver: "d1", batch: true,
        interactiveTransaction: false, asyncInteractiveTransaction: false,
        returning: true, maxParams: 100,
      });
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

async function seedTwo(adapter: any) {
  const a: any = await adapter.insert(posts, { title: "one", version: 1 });
  const b: any = await adapter.insert(posts, { title: "two", version: 1 });
  return [a, b];
}
const titleOf = async (adapter: any, id: number) =>
  (await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, id) })).title;

describe("write-guard failure injection", () => {
  it("guard declared but table missing: loud 500, no rows written, no outbox", async () => {
    const { adapter, client } = await createTestDb();
    // The fixture creates the guard table; drop it to inject the failure.
    await client.execute("DROP TABLE honocube_write_guard");
    const [a, b] = await seedTwo(adapter);
    const outbox: any[] = [];
    const app = createApp({
      adapter: batchDriverLike(adapter),
      atomicity: { writeGuard: true },
      outbox: { sink: (e: any) => outbox.push(e) },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true, outbox: true,
      methods: ["batch-update"],
    } as any);
    const res = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id, b.id], data: { title: "changed" },
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("ATOMIC_BATCH_GUARD_TABLE_MISSING");
    expect(await titleOf(adapter, a.id)).toBe("one");
    expect(await titleOf(adapter, b.id)).toBe("two");
    expect(outbox).toHaveLength(0);
  });

  it("adapter without guardStatement cannot fake CAS atomicity", async () => {
    const { adapter } = await createTestDb();
    const [a, b] = await seedTwo(adapter);
    const app = createApp({
      adapter: batchDriverLike(adapter, { guardStatement: undefined }),
      atomicity: { writeGuard: true },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true,
      methods: ["batch-update"],
    } as any);
    const res = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id, b.id], data: { title: "changed" },
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("ATOMIC_BATCH_GUARD_UNSUPPORTED");
    expect(await titleOf(adapter, a.id)).toBe("one");
  });
});

describe("CAS races", () => {
  it("stale If-Match answers 412 and writes nothing", async () => {
    const { adapter } = await createTestDb();
    const [a] = await seedTwo(adapter);
    const app = createApp({ adapter } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true,
      methods: ["update"],
    } as any);
    const res = await resource.request(`/${a.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "If-Match": 'W/"99"' },
      body: JSON.stringify({ title: "changed" }),
    });
    expect(res.status).toBe(412);
    expect((await res.json()).error.code).toBe("PRECONDITION_FAILED");
    expect(await titleOf(adapter, a.id)).toBe("one");
  });

  it("concurrent version bump between load and write loses the race cleanly", async () => {
    const { adapter, client } = await createTestDb();
    const [a, b] = await seedTwo(adapter);
    await client.execute(
      "CREATE TABLE IF NOT EXISTS honocube_write_guard (id TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK (ok = 1))");
    const app = createApp({
      adapter: batchDriverLike(adapter),
      atomicity: { writeGuard: true },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true,
      methods: ["batch-update"],
      hooks: {
        beforeBatchUpdate: async () => {
          await client.execute({
            sql: "UPDATE posts SET version = 99 WHERE id = ?", args: [b.id],
          });
        },
      },
    } as any);
    const res = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id, b.id], data: { title: "changed" },
    }));
    expect(res.status).toBe(409);
    // Whole batch rolled back, including the row that still matched.
    expect(await titleOf(adapter, a.id)).toBe("one");
    expect(await titleOf(adapter, b.id)).toBe("two");
    // Guard row cleaned up / rolled back with the batch.
    const guard = await client.execute("SELECT count(*) AS n FROM honocube_write_guard");
    expect(Number((guard.rows[0] as any).n)).toBe(0);
  });
});

describe("sink failures", () => {
  it("audit sink throwing (sync mode) logs and never fails the write", async () => {
    const { adapter } = await createTestDb();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const app = createApp({
      adapter,
      logger,
      audit: { mode: "sync" },
      plugins: [{
        name: "exploding-audit", apiVersion: 1,
        capabilities: { auditSink: true },
        register() {},
        auditSink: () => { throw new Error("audit store down"); },
      }],
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      audit: true,
      methods: ["create"],
    } as any);
    const res = await resource.request("/", json("POST", { title: "kept" }));
    expect(res.status).toBe(201);
    const rows = await adapter.findMany(posts, {});
    expect(rows.map((r: any) => r.title)).toEqual(["kept"]);
    expect(logger.error).toHaveBeenCalledWith(
      "Audit logging failed:", expect.any(Error));
  });

  it("outbox sink throwing inside the transaction rolls the write back", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      outbox: {
        sink: async () => { throw new Error("outbox store down"); },
      },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      outbox: true,
      methods: ["create"],
    } as any);
    const res = await resource.request("/", json("POST", { title: "doomed" }));
    expect(res.status).toBe(500);
    expect(await adapter.findMany(posts, {})).toEqual([]);
  });

  it("onEvent throwing surfaces post-commit but does not roll back the write", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      onEvent: async () => { throw new Error("listener down"); },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      methods: ["create"],
    } as any);
    const res = await resource.request("/", json("POST", { title: "committed" }));
    // Pinned behaviour: the row is committed before post-commit
    // effects run; a throwing listener turns the response into a 500
    // even though the write landed. Callers must not retry blindly.
    expect(res.status).toBe(500);
    const rows = await adapter.findMany(posts, {});
    expect(rows.map((r: any) => r.title)).toEqual(["committed"]);
  });
});

describe("after-commit queue", () => {
  it("flush runs tasks once, in order; re-entrant registration does not re-run", async () => {
    const ctx = createRequestContext({} as any);
    const order: string[] = [];
    registerAfterCommit(ctx, () => {
      order.push("first");
      registerAfterCommit(ctx, () => order.push("late"));
    });
    registerAfterCommit(ctx, async () => { order.push("second"); });
    await flushAfterCommit(ctx);
    expect(order).toEqual(["first", "second"]);
    await flushAfterCommit(ctx);
    expect(order).toEqual(["first", "second", "late"]);
  });

  it("discard drops queued tasks (rollback path)", async () => {
    const ctx = createRequestContext({} as any);
    const ran = vi.fn();
    registerAfterCommit(ctx, ran);
    discardAfterCommit(ctx);
    await flushAfterCommit(ctx);
    expect(ran).not.toHaveBeenCalled();
  });

  it("request contexts on a shared adapter never share a queue", async () => {
    const shared: any = { marker: "adapter" };
    const a = createRequestContext(shared);
    const b = createRequestContext(shared);
    const ranA = vi.fn();
    const ranB = vi.fn();
    registerAfterCommit(a, ranA);
    registerAfterCommit(b, ranB);
    await flushAfterCommit(a);
    expect(ranA).toHaveBeenCalledTimes(1);
    expect(ranB).not.toHaveBeenCalled();
    expect((a as any).marker).toBe("adapter");
    expect(shared[AFTER_COMMIT]).toBeUndefined();
    await flushAfterCommit(b);
    expect(ranB).toHaveBeenCalledTimes(1);
  });

  it("flush/discard on a bare adapter without a queue are no-ops", async () => {
    const bare: any = {};
    await expect(flushAfterCommit(bare)).resolves.toBeUndefined();
    expect(() => discardAfterCommit(bare)).not.toThrow();
    // registerAfterCommit creates the queue on first use.
    const ran = vi.fn();
    registerAfterCommit(bare, ran);
    await flushAfterCommit(bare);
    expect(ran).toHaveBeenCalledTimes(1);
  });
});
