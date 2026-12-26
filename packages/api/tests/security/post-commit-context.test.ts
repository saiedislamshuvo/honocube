import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTransactionRunner } from "../../src/data/execution.js";
import { registerAfterCommit } from "../../src/data/post-commit.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.2 / H23: per-request after-commit context; a failed request's
// callbacks are discarded and never flushed by another request.
describe("per-request post-commit context (H23)", () => {
  it("concurrent requests on a shared adapter do not flush each other", async () => {
    const { adapter } = await createTestDb();
    const run = createTransactionRunner(() => adapter as any, () => "batch" as any);
    const events: string[] = [];
    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => { releaseA = r; });

    const a = run({}, async (tx: any) => {
      registerAfterCommit(tx, () => { events.push("A"); });
      await gateA;
      return "a";
    });
    const b = run({}, async (tx: any) => {
      registerAfterCommit(tx, () => { events.push("B"); });
      return "b";
    });
    await b;
    expect(events).toEqual(["B"]);
    releaseA();
    await a;
    expect(events).toEqual(["B", "A"]);
  });

  it("failed request callbacks are discarded, not flushed later", async () => {
    const { adapter } = await createTestDb();
    const run = createTransactionRunner(() => adapter as any, () => "batch" as any);
    const events: string[] = [];
    await expect(run({}, async (tx: any) => {
      registerAfterCommit(tx, () => { events.push("failed"); });
      throw new Error("boom");
    })).rejects.toThrow("boom");
    await run({}, async (tx: any) => {
      registerAfterCommit(tx, () => { events.push("ok"); });
    });
    expect(events).toEqual(["ok"]);
  });

  it("non-enlisting outbox sink is deferred: failed batch persists nothing", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(
      "CREATE TABLE IF NOT EXISTS honocube_write_guard (id TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK (ok = 1))"
    );
    const a: any = await adapter.insert(posts, { title: "one", version: 1 });
    const b: any = await adapter.insert(posts, { title: "two", version: 1 });
    const outbox: any[] = [];
    const app = createApp({
      adapter,
      atomicity: { writeGuard: true },
      outbox: { sink: (e: any) => outbox.push(e) },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true, outbox: true, methods: ["batch-update"],
      hooks: {
        beforeBatchUpdate: async () => {
          await client.execute({ sql: "UPDATE posts SET version = 99 WHERE id = ?", args: [b.id] });
        },
      },
    } as any);
    const res = await resource.request("/batch-update", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [a.id, b.id], data: { title: "changed" } }),
    });
    expect(res.status).toBe(409);
    expect(outbox).toHaveLength(0);
  });
});
