import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.2 / H4+H22: a CAS mismatch in a batch must roll back the WHOLE batch
// (guard statement on batch drivers), never commit row 1 and then 409.
const json = (method: string, body: any) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function seed(adapter: any) {
  const a: any = await adapter.insert(posts, { title: "one", version: 1 });
  const b: any = await adapter.insert(posts, { title: "two", version: 1 });
  return [a, b];
}

describe("atomicity: batch CAS guard (H4)", () => {
  it("guard mismatch rolls back whole batch, 409 without records, no outbox", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(
      "CREATE TABLE IF NOT EXISTS honocube_write_guard (id TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK (ok = 1))"
    );
    const [a, b] = await seed(adapter);
    const outbox: any[] = [];
    const app = createApp({
      adapter,
      atomicity: { writeGuard: true },
      outbox: { sink: (e: any) => outbox.push(e) },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true, outbox: true,
      methods: ["list", "detail", "create", "update", "batch-update"],
      hooks: {
        // Concurrent writer bumps row 2 after the handler loaded it.
        beforeBatchUpdate: async () => {
          await client.execute({ sql: "UPDATE posts SET version = 99 WHERE id = ?", args: [b.id] });
        },
      },
    } as any);

    const res = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id, b.id], data: { title: "changed" },
    }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("changed");
    const rowA: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, a.id) });
    const rowB: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, b.id) });
    expect(rowA.title).toBe("one");
    expect(rowA.version).toBe(1);
    expect(rowB.title).toBe("two");
    expect(outbox).toHaveLength(0);
  });

  it("batch driver without interactive tx and without guard refuses before prepare", async () => {
    const { adapter } = await createTestDb();
    const [a, b] = await seed(adapter);
    // Simulate D1/neon-http: batch yes, interactive transaction no.
    const d1Like: any = new Proxy(adapter, {
      get(t: any, p: string) {
        if (p === "capabilities") return () => ({
          dialect: "sqlite", driver: "d1", batch: true,
          interactiveTransaction: false, returning: true,
        });
        const v = t[p];
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    let hookRan = false;
    const app = createApp({ adapter: d1Like } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      versionControl: true,
      methods: ["batch-update"],
      hooks: { beforeBatchUpdate: async () => { hookRan = true; } },
    } as any);
    const res = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id, b.id], data: { title: "changed" },
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("ATOMIC_BATCH_GUARD_REQUIRED");
    expect(hookRan).toBe(false);
    const rowA: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, a.id) });
    expect(rowA.title).toBe("one");
  });

  it("H22: delete whose predicate no longer matches is not a false success", async () => {
    const { adapter, client } = await createTestDb();
    const [a] = await seed(adapter);
    const outbox: any[] = [];
    const app = createApp({ adapter, outbox: { sink: (e: any) => outbox.push(e) } } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      softDelete: "deletedAt", outbox: true,
      methods: ["delete"],
      hooks: {
        beforeDelete: async (_id: any, _c: any, tx: any) => {
          const ops = tx.getOperators();
          await tx.getDb().update(posts)
            .set({ deletedAt: "2026-01-01" })
            .where(ops.eq(tx.getColumn(posts, "id"), a.id));
        },
      },
    } as any);
    const res = await resource.request(`/${a.id}`, { method: "DELETE" });
    expect([404, 409]).toContain(res.status);
    expect(outbox).toHaveLength(0);
  });

  it("H22: empty-data update emits no outbox/audit effects", async () => {
    const { adapter } = await createTestDb();
    const [a] = await seed(adapter);
    const outbox: any[] = [];
    const app = createApp({ adapter, outbox: { sink: (e: any) => outbox.push(e) } } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string().optional() }),
      outbox: true, methods: ["update", "batch-update"],
    } as any);
    const res = await resource.request(`/${a.id}`, json("PATCH", {}));
    expect(res.status).toBe(200);
    expect(outbox).toHaveLength(0);
    const batch = await resource.request("/batch-update", json("PATCH", {
      ids: [a.id], data: {},
    }));
    expect(batch.status).toBe(200);
    expect((await batch.json()).updated).toBe(0);
    expect(outbox).toHaveLength(0);
  });
});
