import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { createDrizzleAdapter } from "../../src/data/drizzle.js";
import { ApiError } from "../../src/utils/errors.js";

/**
 * Regression suite for the 2026-12-28 load test: concurrent
 * update/transition on libSQL failed ~83-100% with 500
 * TRANSACTION_ACTIVE (`:memory:`, single connection held by an open
 * transaction) / SQLITE_BUSY (file database, one writer lock), and
 * the 500s never reached observability.onError. The adapter now
 * queues SQLite operations (reads shared, writes one at a time,
 * interactive transactions exclusive), retries transient busy
 * contention, and the error handler stashes the root cause for
 * onError.
 */

const items = sqliteTable("items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  status: text("status").default("draft"),
  price: integer("price").default(0),
  tenantId: text("tenant_id"),
  version: integer("version").default(1),
  deletedAt: text("deleted_at"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});

async function setup(url: string, rows = 40) {
  const client = createClient({ url });
  await client.execute(
    `CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
     status TEXT DEFAULT 'draft', price INTEGER DEFAULT 0, tenant_id TEXT,
     version INTEGER DEFAULT 1, deleted_at TEXT, created_at TEXT, updated_at TEXT)`
  );
  const vals = Array.from({ length: rows }, (_, j) => `('Item ${j}','draft',${j})`).join(",");
  await client.execute(`INSERT INTO items (title,status,price) VALUES ${vals}`);
  const errors: unknown[] = [];
  const observed: Array<{ status: number; error: unknown }> = [];
  const app = createApp({
    adapter: createDrizzleAdapter(drizzle(client, { schema: { items } }), {
      dialect: "sqlite",
      schema: { items },
    }),
    runtime: "node-single",
    logger: {
      info() {}, warn() {}, debug() {},
      error(_m: string, e: unknown) { errors.push(e); },
    },
    observability: {
      log: false,
      onError: (o: any, e: unknown) => observed.push({ status: o.status, error: e }),
    },
  } as any);
  const resource = app.defineResource({
    public: true,
    name: "items",
    table: items,
    methods: ["list", "detail", "create", "update", "transition"],
    workflow: {
      field: "status",
      initial: "draft",
      states: { draft: { editable: true }, active: { editable: true } },
      actions: { publish: { from: "draft", to: "active" } },
    },
    validator: z.object({ title: z.string().optional(), price: z.number().optional() }),
  } as any);
  return { client, resource, errors, observed };
}

const json = (body: unknown) => ({
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function statuses(requests: Array<Promise<Response>>): Promise<number[]> {
  const responses = await Promise.all(requests);
  await Promise.all(responses.map((r) => r.text()));
  return responses.map((r) => r.status);
}

describe("SQLite/libSQL concurrent writes", () => {
  it(":memory: concurrent update/transition/create/read all succeed", async () => {
    const { client, resource, errors, observed } = await setup(":memory:");
    try {
      const updates = await statuses(
        Array.from({ length: 40 }, (_, i) =>
          resource.request(`/${i + 1}`, { method: "PATCH", ...json({ price: 1000 + i }) })
        )
      );
      expect(updates).toEqual(Array(40).fill(200));

      const transitions = await statuses(
        Array.from({ length: 40 }, (_, i) =>
          resource.request(`/${i + 1}/transition`, { method: "POST", ...json({ action: "publish" }) })
        )
      );
      expect(transitions).toEqual(Array(40).fill(200));

      // Mixed load: transactional updates racing batch creates and
      // reads — on a single-connection client a read issued while a
      // transaction is open used to fail TRANSACTION_ACTIVE too.
      const mixed = await statuses([
        ...Array.from({ length: 40 }, (_, i) =>
          resource.request(`/${i + 1}`, { method: "PATCH", ...json({ price: 2000 + i }) })
        ),
        ...Array.from({ length: 40 }, (_, i) =>
          resource.request("/", { method: "POST", ...json({ title: `new ${i}`, price: i }) })
        ),
        ...Array.from({ length: 40 }, (_, i) => resource.request(`/${i + 1}`)),
      ]);
      expect(mixed.filter((s) => s >= 500)).toEqual([]);
      expect(mixed.slice(0, 40)).toEqual(Array(40).fill(200));
      expect(mixed.slice(40, 80)).toEqual(Array(40).fill(201));
      expect(mixed.slice(80)).toEqual(Array(40).fill(200));

      const check = await client.execute(
        "SELECT count(*) AS n FROM items WHERE status = 'active' AND price >= 2000"
      );
      expect(Number(check.rows[0]!.n)).toBe(40);
      expect(errors).toEqual([]);
      expect(observed).toEqual([]);
    } finally {
      client.close();
    }
  });

  it("file database: concurrent update/transition/create all succeed (no SQLITE_BUSY)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "honocube-sqlite-"));
    const { client, resource, errors } = await setup(`file:${join(dir, "test.db")}`);
    try {
      const updates = await statuses(
        Array.from({ length: 40 }, (_, i) =>
          resource.request(`/${i + 1}`, { method: "PATCH", ...json({ price: 1000 + i }) })
        )
      );
      expect(updates).toEqual(Array(40).fill(200));

      const transitions = await statuses(
        Array.from({ length: 40 }, (_, i) =>
          resource.request(`/${i + 1}/transition`, { method: "POST", ...json({ action: "publish" }) })
        )
      );
      expect(transitions).toEqual(Array(40).fill(200));

      const creates = await statuses(
        Array.from({ length: 40 }, (_, i) =>
          resource.request("/", { method: "POST", ...json({ title: `new ${i}`, price: i }) })
        )
      );
      expect(creates).toEqual(Array(40).fill(201));
      expect(errors).toEqual([]);
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("two adapters wrapping the same client queue against each other", async () => {
    const client = createClient({ url: ":memory:" });
    try {
      await client.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER)");
      await client.execute("INSERT INTO t VALUES (1, 0)");
      const db = drizzle(client);
      const a: any = createDrizzleAdapter(db, { dialect: "sqlite" });
      const b: any = createDrizzleAdapter(drizzle(client), { dialect: "sqlite" });
      const { sql } = await import("drizzle-orm");
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (i % 2 ? a : b).transaction(async (tx: any) => {
            await tx.execute(sql`UPDATE t SET v = v + 1 WHERE id = 1`);
          })
        )
      );
      const rows = await a.queryRaw(sql`SELECT v FROM t WHERE id = 1`);
      expect(Number(rows[0].v)).toBe(20);
    } finally {
      client.close();
    }
  });

  it("retries transient SQLITE_BUSY on batch and on transaction begin", async () => {
    const busy = () => Object.assign(new Error("SQLITE_BUSY: database is locked"), { code: "SQLITE_BUSY" });
    let batchCalls = 0;
    let txCalls = 0;
    const db: any = {
      batch: async () => {
        batchCalls++;
        if (batchCalls < 3) throw busy();
        return ["ok"];
      },
      transaction: async (cb: any) => {
        txCalls++;
        if (txCalls < 3) throw busy();
        return cb({});
      },
    };
    const adapter: any = createDrizzleAdapter(db, { dialect: "sqlite", driver: "libsql" });
    await expect(adapter.batch([{}])).resolves.toEqual(["ok"]);
    expect(batchCalls).toBe(3);

    let callbackRuns = 0;
    await expect(
      adapter.transaction(async () => { callbackRuns++; return "done"; })
    ).resolves.toBe("done");
    expect(txCalls).toBe(3);
    // The callback only ever ran once: busy retries happen before
    // it starts, so user hooks cannot duplicate.
    expect(callbackRuns).toBe(1);
  });

  it("does not retry a busy error thrown after the transaction callback ran", async () => {
    let txCalls = 0;
    const db: any = {
      transaction: async (cb: any) => { txCalls++; return cb({}); },
    };
    const adapter: any = createDrizzleAdapter(db, { dialect: "sqlite", driver: "libsql" });
    await expect(
      adapter.transaction(async () => {
        throw Object.assign(new Error("SQLITE_BUSY: database is locked"), { code: "SQLITE_BUSY" });
      })
    ).rejects.toThrow("SQLITE_BUSY");
    expect(txCalls).toBe(1);
  });

  it("sqliteConcurrency: parallel and PostgreSQL transactions are not queued", async () => {
    const overlap = async (adapter: any): Promise<number> => {
      let active = 0;
      let maxActive = 0;
      await Promise.all(
        Array.from({ length: 5 }, () =>
          adapter.transaction(async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, 10));
            active--;
          })
        )
      );
      return maxActive;
    };
    const mockDb = () => ({ transaction: async (cb: any) => cb({}) }) as any;

    const parallel: any = createDrizzleAdapter(mockDb(), {
      dialect: "sqlite", driver: "libsql", sqliteConcurrency: "parallel",
    });
    expect(await overlap(parallel)).toBeGreaterThan(1);

    const pg: any = createDrizzleAdapter(mockDb(), {
      dialect: "postgresql", driver: "postgres-js",
    });
    expect(await overlap(pg)).toBeGreaterThan(1);

    const serialized: any = createDrizzleAdapter(mockDb(), {
      dialect: "sqlite", driver: "libsql",
    });
    expect(await overlap(serialized)).toBe(1);
  });
});

describe("observability onError", () => {
  it("500 root cause reaches onError; 404 does not", async () => {
    const { client, resource, observed } = await setup(":memory:", 1);
    try {
      const missing = await resource.request("/999");
      expect(missing.status).toBe(404);
      expect(observed).toEqual([]);
    } finally {
      client.close();
    }

    const { adapter } = await import("../fixtures/db.js").then((m) => m.createTestDb());
    const seen: Array<{ status: number; message: string }> = [];
    let failWith: unknown = new Error("boom-root-cause");
    const app = createApp({
      adapter,
      runtime: "node-single",
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      observability: {
        log: false,
        onError: (o: any, e: unknown) =>
          seen.push({ status: o.status, message: e instanceof Error ? e.message : String(e) }),
      },
      middleware: [
        async (_c: any, next: any) => {
          if (failWith) throw failWith;
          await next();
        },
      ],
    } as any);
    const { posts } = await import("../fixtures/db.js");
    const failing = app.defineResource({
      public: true, name: "posts", table: posts, methods: ["list"],
      validator: z.object({ title: z.string() }),
    } as any);

    const res = await failing.request("/");
    expect(res.status).toBe(500);
    expect(seen).toEqual([{ status: 500, message: "boom-root-cause" }]);

    failWith = ApiError.internal("adapter exploded");
    const res2 = await failing.request("/");
    expect(res2.status).toBe(500);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ status: 500, message: "adapter exploded" });

    failWith = null;
    const ok = await failing.request("/");
    expect(ok.status).toBe(200);
    expect(seen).toHaveLength(2);
  });
});
