import { describe, it, expect } from "vitest";
import { z } from "zod";
import { mysqlTable, int, varchar } from "drizzle-orm/mysql-core";
import { createApp } from "../../src/core/factory.js";
import { createDrizzleAdapter } from "../../src/adapters/drizzle.js";
import {
  rowsPerChunk, resolveMaxParams, mapReturnedRows, extractReturnedRows,
} from "../../src/kernel/multi-row-insert.js";
import { createTestDb, posts, users, comments } from "../fixtures/db.js";

/**
 * Safe-subset multi-row INSERT for atomic batch creates: consecutive
 * homogeneous creates collapse into chunked INSERTs only when there
 * are no relations, no outbox enlistment, the adapter opts in, and
 * returned rows can be mapped back safely (client id, or position
 * when nothing consumes per-unit identity). Everything else keeps
 * the per-row path.
 */
describe("multi-row insert (safe subset)", () => {
  const json = (body: any) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  /** Counting wrapper; transaction adapters are wrapped too. */
  function counting(base: any, tweak?: (a: any) => Record<string, any>) {
    const counts = {
      batchStmts: [] as number[],
      insertStmt: 0,
      insertManyStmtRows: [] as number[],
      insertResult: 0,
      insertManyRows: [] as number[],
    };
    const wrap = (a: any): any => ({
      ...a,
      batch: async (stmts: any[]) => {
        counts.batchStmts.push(stmts.length);
        return a.batch(stmts);
      },
      insertStmt: (...args: any[]) => { counts.insertStmt++; return a.insertStmt(...args); },
      insertManyStmt: typeof a.insertManyStmt === "function"
        ? (table: any, rows: any[]) => {
            counts.insertManyStmtRows.push(rows.length);
            return a.insertManyStmt(table, rows);
          }
        : undefined,
      insertResult: async (...args: any[]) => { counts.insertResult++; return a.insertResult(...args); },
      insertMany: typeof a.insertMany === "function"
        ? async (table: any, rows: any[]) => {
            counts.insertManyRows.push(rows.length);
            return a.insertMany(table, rows);
          }
        : undefined,
      transaction: (cb: any) => a.transaction((tx: any) => cb(wrap(tx))),
      ...(tweak ? tweak(a) : {}),
    });
    return { adapter: wrap(base), counts };
  }

  const capsOverride = (caps: Record<string, any>) => (a: any) => ({
    capabilities: () => ({ ...a.capabilities(), ...caps }),
  });

  function postsResource(app: any, extra: any = {}) {
    return app.defineResource({
      public: true, name: "posts", table: posts,
      methods: ["batch-create", "list"],
      validator: z.object({
        id: z.number().optional(),
        title: z.string(),
        content: z.string().optional(),
        slug: z.string().optional(),
        price: z.number().optional(),
      }),
      ...extra,
    } as any);
  }

  const homogeneous = (n: number, offset = 0) =>
    Array.from({ length: n }, (_, i) => ({
      title: `t${offset + i}`, content: "c", slug: `s${offset + i}`, price: i,
    }));

  it("homogeneous batch-create collapses to one statement", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const resource = postsResource(createApp({ adapter }));

    const res = await resource.request("/batch-create", json({ items: homogeneous(10) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.created).toBe(10);
    expect(body.data.map((r: any) => r.title)).toEqual(homogeneous(10).map((r) => r.title));
    expect(new Set(body.data.map((r: any) => r.id)).size).toBe(10);
    // 10 creates, 1 multi-row statement in 1 driver batch.
    expect(counts.insertManyStmtRows).toEqual([10]);
    expect(counts.insertStmt).toBe(0);
    expect(counts.batchStmts).toEqual([1]);
  });

  it("heterogeneous key sets fall back to per-row inserts", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const resource = postsResource(createApp({ adapter }));

    const items = [
      { title: "a" }, { title: "b", content: "x" },
      { title: "c" }, { title: "d", content: "y" },
    ];
    const res = await resource.request("/batch-create", json({ items }));
    expect(res.status).toBe(201);
    expect((await res.json()).data.map((r: any) => r.title)).toEqual(["a", "b", "c", "d"]);
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertStmt).toBe(4);
    expect(counts.batchStmts).toEqual([4]);
  });

  it("outbox enlistment falls back to per-row inserts", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const outbox: any[] = [];
    const app = createApp({ adapter, outbox: { sink: (e: any) => outbox.push(e) } } as any);
    const resource = postsResource(app, { outbox: true });

    const res = await resource.request("/batch-create", json({ items: homogeneous(4) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertManyRows).toEqual([]);
    expect(counts.insertResult).toBe(4);
    expect(outbox).toHaveLength(4);
    expect(outbox.map((e) => e.payload.data.title)).toEqual(body.data.map((r: any) => r.title));
    expect(outbox.map((e) => e.recordId ?? e.payload.id)).toEqual(body.data.map((r: any) => r.id));
  });

  it("relation payloads fall back to per-row inserts", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const resource = postsResource(createApp({ adapter }), {
      validator: z.object({
        title: z.string(),
        comments: z.array(z.object({ author: z.string(), content: z.string() })).optional(),
      }),
      relations: {
        many: [{
          name: "comments", table: comments, foreignKey: "postId", referenceKey: "id",
          schema: z.object({ author: z.string(), content: z.string() }),
        }],
      },
    });

    const items = [1, 2, 3].map((n) => ({
      title: `p${n}`, comments: [{ author: "a", content: `c${n}` }],
    }));
    const res = await resource.request("/batch-create", json({ items }));
    expect(res.status).toBe(201);
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertManyRows).toEqual([]);
    const written = await base.findMany(comments, {});
    expect(written).toHaveLength(3);
    expect((written as any[]).map((c) => c.content).sort()).toEqual(["c1", "c2", "c3"]);
  });

  it("chunk boundaries follow the D1 parameter budget", async () => {
    // Cap math: floor(maxParams / columns), minimum 1; unknown = 100.
    expect(rowsPerChunk(100, 4)).toBe(25);
    expect(rowsPerChunk(100, 3)).toBe(33);
    expect(rowsPerChunk(100, 200)).toBe(1);
    expect(rowsPerChunk(32766, 4)).toBe(8191);
    expect(resolveMaxParams(undefined)).toBe(100);
    expect(resolveMaxParams({ maxParams: 100 } as any)).toBe(100);
    expect(resolveMaxParams({} as any)).toBe(100);

    const { adapter: base } = await createTestDb();
    // D1-shaped capabilities over the libSQL test db: 100 params,
    // 4 prepared columns -> 25 rows per chunk.
    const { adapter, counts } = counting(base, capsOverride({ driver: "d1", maxParams: 100 }));
    const resource = postsResource(createApp({ adapter }));

    const res = await resource.request("/batch-create", json({ items: homogeneous(30) }));
    expect(res.status).toBe(201);
    expect((await res.json()).created).toBe(30);
    expect(counts.insertManyStmtRows).toEqual([25, 5]);
    expect(counts.batchStmts).toEqual([2]);
  });

  it("non-returning (MySQL-shaped) dialect: client ids collapse, generated ids fall back", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(
      base, capsOverride({ dialect: "mysql", driver: "mysql2", returning: false, maxParams: 65535 })
    );
    const resource = postsResource(createApp({ adapter }));

    // Generated ids cannot be read back without RETURNING: per-row.
    const generated = await resource.request("/batch-create", json({ items: homogeneous(4) }));
    expect(generated.status).toBe(201);
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertStmt).toBe(4);

    // Client ids on every row: one multi-row statement, records
    // mapped by client id.
    const items = homogeneous(4, 100).map((item, i) => ({ id: 201 + i, ...item }));
    const client = await resource.request("/batch-create", json({ items }));
    expect(client.status).toBe(201);
    const body = await client.json();
    expect(body.data.map((r: any) => [r.id, r.title]))
      .toEqual(items.map((item) => [item.id, item.title]));
    expect(counts.insertManyStmtRows).toEqual([4]);
  });

  it("afterHook receives the correct record per unit (client ids collapse)", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const hooked: any[] = [];
    const resource = postsResource(createApp({ adapter }), {
      hooks: { afterCreate: async (record: any) => { hooked.push(record); } },
    });

    const items = homogeneous(4, 200).map((item, i) => ({ id: 301 + i, ...item }));
    const res = await resource.request("/batch-create", json({ items }));
    expect(res.status).toBe(201);
    expect(counts.insertManyStmtRows).toEqual([4]);
    expect(hooked.map((r) => [r.id, r.title])).toEqual(items.map((item) => [item.id, item.title]));
  });

  it("afterHook with generated ids falls back per-row (identity safety)", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const hooked: any[] = [];
    const resource = postsResource(createApp({ adapter }), {
      hooks: { afterCreate: async (record: any) => { hooked.push(record); } },
    });

    const res = await resource.request("/batch-create", json({ items: homogeneous(4) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertManyRows).toEqual([]);
    expect(hooked.map((r) => [r.id, r.title]))
      .toEqual(body.data.map((r: any) => [r.id, r.title]));
  });

  it("audit with generated ids falls back per-row (effect identity)", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const audit: any[] = [];
    const plugin = {
      name: "audit-capture", apiVersion: 1,
      capabilities: { auditSink: true },
      register() {},
      auditSink: (entry: any) => { audit.push(entry); },
    };
    const app = createApp({ adapter, plugins: [plugin], audit: { mode: "sync" } } as any);
    const resource = postsResource(app, { audit: true });

    const res = await resource.request("/batch-create", json({ items: homogeneous(3) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(audit.map((e) => e.recordId)).toEqual(body.data.map((r: any) => r.id));
  });

  it("custom adapter without the opt-in keeps per-row inserts", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base, () => ({
      insertManyStmt: undefined, insertMany: undefined,
    }));
    const resource = postsResource(createApp({ adapter }));

    const res = await resource.request("/batch-create", json({ items: homogeneous(4) }));
    expect(res.status).toBe(201);
    expect(counts.insertManyStmtRows).toEqual([]);
    expect(counts.insertStmt).toBe(4);
  });

  it("imperative (transaction) path groups via insertMany", async () => {
    const { adapter: base } = await createTestDb();
    const { adapter, counts } = counting(base);
    const hooked: any[] = [];
    const resource = postsResource(createApp({ adapter, strategy: "transaction" } as any), {
      hooks: { afterCreate: async (record: any) => { hooked.push(record); } },
    });

    const items = homogeneous(6, 300).map((item, i) => ({ id: 401 + i, ...item }));
    const res = await resource.request("/batch-create", json({ items }));
    expect(res.status).toBe(201);
    expect(counts.insertManyRows).toEqual([6]);
    expect(counts.insertResult).toBe(0);
    expect(hooked.map((r) => [r.id, r.title])).toEqual(items.map((item) => [item.id, item.title]));
  });

  it("one failing row rolls back the whole atomic batch", async () => {
    for (const strategy of [undefined, "transaction"] as const) {
      const { adapter } = await createTestDb();
      const app = createApp({ adapter, ...(strategy ? { strategy } : {}) } as any);
      const resource = app.defineResource({
        public: true, name: "users", table: users,
        methods: ["batch-create", "list"],
        validator: z.object({ name: z.string(), email: z.string() }),
      } as any);

      const res = await resource.request("/batch-create", json({
        items: [
          { name: "a", email: "dup@example.com" },
          { name: "b", email: "other@example.com" },
          { name: "c", email: "dup@example.com" },
        ],
      }));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await adapter.findMany(users, {})).toHaveLength(0);
    }
  });

  it("returned-row mapping: client id wins over position, missing client row stays unmapped", () => {
    const units = [
      { data: { id: 1, title: "a" } },
      { data: { id: 2, title: "b" } },
      { data: { title: "c" } },
    ];
    const rows = [
      { id: 2, title: "b" },
      { id: 9, title: "c" },
      { id: 1, title: "a" },
    ];
    const mapped = mapReturnedRows(units, rows);
    expect(mapped.get(units[0]).title).toBe("a");
    expect(mapped.get(units[1]).title).toBe("b");
    expect(mapped.get(units[2]).title).toBe("c");

    const missing = mapReturnedRows(units.slice(0, 2), [{ id: 2, title: "b" }]);
    expect(missing.has(units[0])).toBe(false);
    expect(missing.get(units[1]).title).toBe("b");

    // Dialect result shapes.
    expect(extractReturnedRows([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(extractReturnedRows({ results: [{ id: 1 }] })).toEqual([{ id: 1 }]);
    expect(extractReturnedRows({ rows: [{ id: 1 }] })).toEqual([{ id: 1 }]);
    expect(extractReturnedRows([{ affectedRows: 2, insertId: 5 }, []])).toEqual([]);
  });

  it("drizzle adapter: capabilities budgets and MySQL insertMany contract", async () => {
    const { adapter: sqliteAdapter } = await createTestDb();
    expect((sqliteAdapter as any).capabilities()).toMatchObject({
      dialect: "sqlite", returning: true, maxParams: 32766,
    });
    expect(createDrizzleAdapter({} as any, { dialect: "sqlite", driver: "d1" }).capabilities())
      .toMatchObject({ driver: "d1", maxParams: 100 });
    // Known drivers budget by dialect; an unidentified driver is
    // conservative (100) until declared explicitly.
    expect(createDrizzleAdapter({} as any, { dialect: "postgresql", driver: "postgres-js" }).capabilities())
      .toMatchObject({ returning: true, maxParams: 65535 });
    expect(createDrizzleAdapter({} as any, { dialect: "mysql", driver: "mysql2" }).capabilities())
      .toMatchObject({ returning: false, maxParams: 65535 });
    expect(createDrizzleAdapter({} as any, { dialect: "postgresql" }).capabilities())
      .toMatchObject({ driver: "unknown", maxParams: 100, interactiveTransaction: false });

    // MySQL-shaped mock db: insert().values(rows) packet, then the
    // client-id re-read through select().from().$dynamic().where().
    const mysqlUsers = mysqlTable("users", {
      id: int("id").primaryKey(),
      name: varchar("name", { length: 64 }),
    });
    const inserted: any[] = [];
    const stored = [{ id: 2, name: "b" }, { id: 1, name: "a" }];
    const mockDb: any = {
      insert: () => ({
        values: (rows: any) => {
          inserted.push(rows);
          return Promise.resolve([{ affectedRows: rows.length, insertId: 0 }, []]);
        },
      }),
      select: () => ({
        from: () => ({
          $dynamic() { return this; },
          where() { return this; },
          limit() { return this; },
          offset() { return this; },
          then(resolve: any) { resolve(stored); },
        }),
      }),
    };
    const mysqlAdapter: any = createDrizzleAdapter(mockDb, { dialect: "mysql" });

    // insertManyStmt is a plain multi-row values() statement.
    await mysqlAdapter.insertManyStmt(mysqlUsers, [{ id: 1, name: "a" }, { id: 2, name: "b" }]);
    expect(inserted[0]).toEqual([{ id: 1, name: "a" }, { id: 2, name: "b" }]);

    // insertMany re-reads by client ids (order as fetched; the
    // pipeline maps by id).
    const rows = await mysqlAdapter.insertMany(mysqlUsers, [{ id: 1, name: "a" }, { id: 2, name: "b" }]);
    expect(rows).toEqual(stored);

    // Generated ids on MySQL are refused before any insert.
    const before = inserted.length;
    await expect(mysqlAdapter.insertMany(mysqlUsers, [{ name: "x" }, { name: "y" }]))
      .rejects.toThrow(/client-generated id/);
    expect(inserted.length).toBe(before);
  });
});
