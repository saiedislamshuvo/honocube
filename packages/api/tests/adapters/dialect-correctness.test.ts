import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { sql, getTableColumns } from "drizzle-orm";
import { pgTable, integer as pgInt, text as pgText, timestamp as pgTs, bigint as pgBig, decimal as pgDec, PgDialect } from "drizzle-orm/pg-core";
import { mysqlTable, int as myInt, varchar as myVarchar, datetime as myDt, timestamp as myTs, bigint as myBig, decimal as myDec, MySqlDialect } from "drizzle-orm/mysql-core";
import { sqliteTable, integer as sqInt, text as sqText } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { createDrizzleAdapter } from "../../src/data/drizzle.js";
import { createTestDb, posts } from "../fixtures/db.js";
import { nextVersionValue } from "../../src/policy/occ.js";
import { errorChainMatches } from "../../src/utils/errors.js";
import { stampForColumn, coerceForColumn, valuesEqual } from "../../src/kernel/column-values.js";
import { buildDateBucketSql } from "../../src/kernel/date-buckets.js";
import { formatMetricValue } from "../../src/kernel/aggregate.js";
import {
  resolveSearchStrategy, buildLikeCondition, sanitizeFulltextQuery,
} from "../../src/data/search/engine.js";
import { seedSqliteNamingCounter } from "../../src/schema/sqlite.js";

const pgItems = pgTable("items", {
  id: pgInt("id").primaryKey(),
  name: pgText("name"),
  createdAt: pgTs("created_at"),
  createdStr: pgTs("created_str", { mode: "string" }),
  deletedAt: pgTs("deleted_at"),
  version: pgBig("version", { mode: "bigint" }),
  amount: pgDec("amount"),
});
const myItems = mysqlTable("items", {
  id: myInt("id").primaryKey(),
  name: myVarchar("name", { length: 64 }),
  createdAt: myDt("created_at"),
  createdStr: myDt("created_str", { mode: "string" }),
  tsAt: myTs("ts_at"),
  version: myBig("version", { mode: "bigint" }),
  amount: myDec("amount"),
});

describe("dialect correctness", () => {
  it("OCC next version never concatenates string/bigint versions", () => {
    expect(nextVersionValue(2)).toBe(3);
    expect(nextVersionValue("2")).toBe("3");
    expect(nextVersionValue("9007199254740993")).toBe("9007199254740994");
    expect(nextVersionValue(2n)).toBe(3n);
  });

  it("column-aware stamps: Date for date-mode, ISO for string/text", () => {
    const when = new Date("2026-01-02T03:04:05.000Z");
    const pg = getTableColumns(pgItems) as any;
    const my = getTableColumns(myItems) as any;
    expect(stampForColumn(pg.createdAt, when)).toBe(when);
    expect(stampForColumn(pg.createdStr, when)).toBe(when.toISOString());
    expect(stampForColumn(pg.name, when)).toBe(when.toISOString());
    expect(stampForColumn(my.createdAt, when)).toBe(when);
    expect(stampForColumn(my.tsAt, when)).toBe(when);
    expect(stampForColumn(my.createdStr, when)).toBe(when.toISOString());
    // The mapper that used to crash on ISO strings accepts the stamp.
    expect(() => pg.createdAt.mapToDriverValue(stampForColumn(pg.createdAt, when))).not.toThrow();
    expect(() => my.createdAt.mapToDriverValue(stampForColumn(my.createdAt, when))).not.toThrow();
    expect(() => pg.createdAt.mapToDriverValue(when.toISOString())).toThrow();
    // Coercion for filters/cursors/bounds.
    expect(coerceForColumn(pg.createdAt, when.toISOString())).toEqual(when);
    expect(coerceForColumn(pg.createdStr, when)).toBe(when.toISOString());
    expect(coerceForColumn(pg.version, "9007199254740993")).toBe(9007199254740993n);
    expect(coerceForColumn(pg.id, "42")).toBe(42);
  });

  it("create/update/soft-delete/restore stamp sqlite integer-timestamp columns as Date", async () => {
    const { adapter, db, client } = await createTestDb();
    await client.execute(`CREATE TABLE ts_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT,
      created_at INTEGER, updated_at INTEGER, deleted_at INTEGER)`);
    const tsItems = sqliteTable("ts_items", {
      id: sqInt("id").primaryKey({ autoIncrement: true }),
      name: sqText("name"),
      createdAt: sqInt("created_at", { mode: "timestamp" }),
      updatedAt: sqInt("updated_at", { mode: "timestamp" }),
      deletedAt: sqInt("deleted_at", { mode: "timestamp" }),
    });
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "ts-items",
      table: tsItems, validator: z.object({ name: z.string() }),
      timestamps: true, softDelete: "deletedAt",
      methods: ["create", "update", "delete", "restore", "detail"],
    } as any);
    const created = await resource.request("/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "a" }),
    });
    expect(created.status).toBe(201);
    const { data } = await created.json();
    const rows: any = await db.select().from(tsItems);
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].updatedAt).toBeInstanceOf(Date);

    const del = await resource.request(`/${data.id}`, { method: "DELETE" });
    expect(del.status).toBeLessThan(300);
    const afterDelete: any = await db.select().from(tsItems);
    expect(afterDelete[0].deletedAt).toBeInstanceOf(Date);

    const restored = await resource.request(`/${data.id}/restore`, { method: "POST" });
    expect(restored.status).toBeLessThan(300);
    const afterRestore: any = await db.select().from(tsItems);
    expect(afterRestore[0].deletedAt).toBeNull();
    expect(afterRestore[0].updatedAt).toBeInstanceOf(Date);
  });

  it("search strategy validation refuses wrong-dialect strategies loudly", () => {
    expect(() => resolveSearchStrategy({ fields: ["t"], strategy: "fts5", virtualTable: { tableName: "x" } }, "postgresql"))
      .toThrow(/requires the sqlite dialect/);
    expect(() => resolveSearchStrategy({ fields: ["t"], strategy: "tsvector" }, "sqlite"))
      .toThrow(/requires the postgresql dialect/);
    expect(() => resolveSearchStrategy({ fields: ["t"], strategy: "fulltext" }, "postgresql"))
      .toThrow(/requires the mysql dialect/);
    expect(() => resolveSearchStrategy({ fields: ["t"], strategy: "fts5" }, "sqlite"))
      .toThrow(/virtualTable/);
    expect(resolveSearchStrategy({ fields: ["t"], strategy: "fulltext" }, "mysql")).toBe("fulltext");
    // auto: fulltext only when declared, never guessed.
    expect(resolveSearchStrategy({ fields: ["t"] }, "mysql")).toBe("like");
    expect(resolveSearchStrategy({ fields: ["t"], fulltext: true }, "mysql")).toBe("fulltext");
    expect(sanitizeFulltextQuery('hello +world* "x"')).toBe("+hello* +world* +x*");
  });

  it("PG LIKE is ILIKE; other dialects stay LIKE", () => {
    const col = (getTableColumns(pgItems) as any).name;
    const pgRender = (expr: any) => new PgDialect().sqlToQuery(expr).sql;
    const myRender = (expr: any) => new MySqlDialect().sqlToQuery(expr).sql;
    expect(pgRender(buildLikeCondition(col, "a%b", sql, "postgresql"))).toContain("ILIKE");
    expect(myRender(buildLikeCondition((getTableColumns(myItems) as any).name, "a%b", sql, "mysql"))).not.toContain("ILIKE");
  });

  it("MySQL no-op update is matched, not a false CAS miss", async () => {
    const stored = { id: 1, name: "same", version: 2 };
    const mockDb: any = {
      update: () => ({ set: () => ({ where: async () => [{ affectedRows: 0, insertId: 0 }, []] }) }),
      select: () => ({ from: () => ({ $dynamic() { return this; },
        where() { return this; }, limit() { return this; }, offset() { return this; },
        then(resolve: any) { resolve([stored]); } }) }),
    };
    const adapter: any = createDrizzleAdapter(mockDb, { dialect: "mysql", driver: "mysql2" });
    const matched = await adapter.updateResult(myItems, 1, { name: "same" });
    expect(matched).toEqual({ record: stored, affectedRows: 1 });

    const missDb: any = {
      update: () => ({ set: () => ({ where: async () => [{ affectedRows: 0, insertId: 0 }, []] }) }),
      select: () => ({ from: () => ({ $dynamic() { return this; },
        where() { return this; }, limit() { return this; }, offset() { return this; },
        then(resolve: any) { resolve([]); } }) }),
    };
    const missAdapter: any = createDrizzleAdapter(missDb, { dialect: "mysql", driver: "mysql2" });
    expect(await missAdapter.updateResult(myItems, 1, { name: "x" }))
      .toEqual({ record: null, affectedRows: 0 });
  });

  it("unknown driver: conservative capabilities + warning; explicit driver trusted", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const unknown: any = createDrizzleAdapter({} as any, { dialect: "postgresql" });
      expect(unknown.capabilities()).toMatchObject({
        driver: "unknown", interactiveTransaction: false,
        asyncInteractiveTransaction: false, maxParams: 100,
      });
      expect(warn.mock.calls.flat().join(" ")).toMatch(/explicit\s+driver/);
      const known: any = createDrizzleAdapter({} as any, { dialect: "postgresql", driver: "postgres-js" });
      expect(known.capabilities()).toMatchObject({
        driver: "postgres-js", interactiveTransaction: true, maxParams: 65535,
      });
    } finally { warn.mockRestore(); }
  });

  it("sync driver transaction runs async callback inside BEGIN/COMMIT, rolls back on throw", async () => {
    const statements: string[] = [];
    const mockDb: any = {
      run: (q: any) => { statements.push(JSON.stringify(q)); return { changes: 0 }; },
      transaction: () => { throw new Error("driver transaction must not be used for async callbacks"); },
    };
    const adapter: any = createDrizzleAdapter(mockDb, { dialect: "sqlite", driver: "better-sqlite3" });
    expect(adapter.capabilities()).toMatchObject({ interactiveTransaction: true, asyncInteractiveTransaction: false });
    const out = await adapter.transaction(async () => {
      await new Promise((r) => setTimeout(r, 1));
      return "done";
    });
    expect(out).toBe("done");
    expect(statements.join(" ")).toContain("BEGIN");
    expect(statements.join(" ")).toContain("COMMIT");
    await expect(adapter.transaction(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(statements.join(" ")).toContain("ROLLBACK");
  });

  it("findMany limit 0 honored; offset without limit valid", async () => {
    const { adapter } = await createTestDb();
    await adapter.insert(posts, { title: "One" });
    await adapter.insert(posts, { title: "Two" });
    expect(await adapter.findMany(posts, { limit: 0 })).toEqual([]);
    const offsetRows: any = await adapter.findMany(posts, { offset: 1, orderBy: { field: "id", direction: "asc" } });
    expect(offsetRows).toHaveLength(1);
    await expect(adapter.findMany(posts, { limit: -1 })).rejects.toThrow(/non-negative/);
  });

  it("cursor pages include NULL sort rows in both directions", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(`CREATE TABLE null_items (
      id INTEGER PRIMARY KEY, name TEXT, score INTEGER)`);
    await client.execute(`INSERT INTO null_items (id, name, score) VALUES
      (1,'a',10),(2,'b',NULL),(3,'c',20),(4,'d',NULL),(5,'e',30)`);
    const nullItems = sqliteTable("null_items", {
      id: sqInt("id").primaryKey(), name: sqText("name"), score: sqInt("score"),
    });
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "null-items",
      table: nullItems, validator: z.object({ name: z.string() }),
      pagination: { type: "cursor", defaultLimit: 2 },
      methods: ["list"],
    } as any);
    const collect = async (order: string) => {
      const ids: number[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const qs = `?limit=2&sort=score&order=${order}${cursor ? `&after=${cursor}` : ""}`;
        const res = await resource.request(qs);
        expect(res.status).toBe(200);
        const body = await res.json();
        ids.push(...body.data.map((r: any) => r.id));
        cursor = body.meta.nextCursor;
        if (!cursor) break;
      }
      return ids;
    };
    // ASC NULLS LAST, id ASC tie-break: 10,20,30,NULL(2),NULL(4)
    expect(await collect("asc")).toEqual([1, 3, 5, 2, 4]);
    // DESC NULLS FIRST, id DESC tie-break: NULL(4),NULL(2),30,20,10
    expect(await collect("desc")).toEqual([4, 2, 5, 3, 1]);
  });

  it("aggregate formatRow preserves Date/decimal/bigint precision", () => {
    const pg = getTableColumns(pgItems) as any;
    expect(formatMetricValue("max", pg.createdAt, new Date("2026-01-02T03:04:05Z")))
      .toBe("2026-01-02T03:04:05.000Z");
    expect(formatMetricValue("sum", pg.amount, "12345678901234567890.50"))
      .toBe("12345678901234567890.50");
    expect(formatMetricValue("min", pg.version, "9007199254740993")).toBe("9007199254740993");
    expect(formatMetricValue("sum", pg.id, "42")).toBe(42);
    expect(formatMetricValue("avg", pg.id, "1.23456")).toBe(1.2346);
    expect(formatMetricValue("max", pg.name, "zebra")).toBe("zebra");
    expect(formatMetricValue("count", undefined, "7")).toBe(7);
  });

  it("date bucket week labels are ISO across dialects (sqlite computed)", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(`CREATE TABLE bucket_items (id INTEGER PRIMARY KEY, at TEXT)`);
    // 2021-01-01 is ISO 2020-W53; 2019-12-30 is ISO 2020-W01.
    await client.execute(`INSERT INTO bucket_items VALUES
      (1,'2021-01-01T10:00:00.000Z'),(2,'2019-12-30T10:00:00.000Z'),(3,'2026-01-02T10:00:00.000Z')`);
    const bucketItems = sqliteTable("bucket_items", { id: sqInt("id").primaryKey(), at: sqText("at") });
    const cols = adapter.getColumns(bucketItems) as any;
    const rows = await adapter.queryRaw(
      sql`select ${buildDateBucketSql("sqlite", sql, cols.at, "week")} as label from bucket_items order by id`
    );
    expect(rows.map((r: any) => r.label)).toEqual(["2020-W53", "2020-W01", "2026-W01"]);
    const pgLabel = new PgDialect().sqlToQuery(
      buildDateBucketSql("postgresql", sql, (getTableColumns(pgItems) as any).createdAt, "week")).sql;
    expect(pgLabel).toContain('IYYY-"W"IW');
    const myLabel = new MySqlDialect().sqlToQuery(
      buildDateBucketSql("mysql", sql, (getTableColumns(myItems) as any).createdAt, "week")).sql;
    expect(myLabel).toContain("%x-W%v");
  });

  it("error cause chain: wrapped messages match; seed is one atomic upsert", async () => {
    const wrapped = new Error("Failed query", {
      cause: new Error("driver", { cause: new Error("UNIQUE constraint failed: honocube_naming_counter") }),
    } as any);
    expect(errorChainMatches(wrapped, /unique/i)).toBe(true);
    // Seed no longer inserts-then-updates on conflict (table-ports
    // Phase 1): one atomic raise-floor upsert, errors rethrow as-is.
    let calls = 0;
    const executor = {
      queryRaw: async () => { calls++; throw wrapped; },
    };
    await expect(
      seedSqliteNamingCounter(executor, { series: "INV-", value: 5 })
    ).rejects.toBe(wrapped);
    expect(calls).toBe(1);
  });

  it("import unchanged equality is type-aware", () => {
    expect(valuesEqual(new Date("2026-01-02T03:04:05Z"), "2026-01-02T03:04:05.000Z")).toBe(true);
    expect(valuesEqual("1.50", 1.5)).toBe(true);
    expect(valuesEqual("9007199254740993", "9007199254740993")).toBe(true);
    expect(valuesEqual("9007199254740993", 9007199254740992)).toBe(false);
    expect(valuesEqual(2n, "2")).toBe(true);
    expect(valuesEqual("abc", "abd")).toBe(false);
    expect(valuesEqual(null, undefined)).toBe(false);
    expect(valuesEqual("2026-01-02", "2026-01-03")).toBe(false);
  });
});

describe("live-harness regressions (pglite/D1)", () => {
  it("bigint values serialize as exact strings, never 500", async () => {
    const { adapter } = await createTestDb();
    await adapter.insert(posts, { title: "Big" });
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts, validator: z.object({ title: z.string() }),
      transform: (row: any) => ({ ...row, version: 9007199254740993n }),
      methods: ["list", "detail"],
    } as any);
    const list = await resource.request("/?limit=1");
    expect(list.status).toBe(200);
    expect((await list.json()).data[0].version).toBe("9007199254740993");
  });

  it("offset first page with explicit sort emits nextCursor for keyset walk", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute(`CREATE TABLE walk_items (id INTEGER PRIMARY KEY, name TEXT, score INTEGER)`);
    await client.execute(`INSERT INTO walk_items VALUES (1,'a',10),(2,'b',NULL),(3,'c',20)`);
    const walkItems = sqliteTable("walk_items", {
      id: sqInt("id").primaryKey(), name: sqText("name"), score: sqInt("score"),
    });
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "walk-items",
      table: walkItems, validator: z.object({ name: z.string() }),
      pagination: { type: "both", defaultLimit: 2 }, methods: ["list"],
    } as any);
    const p1 = await (await resource.request("/?limit=2&sort=score&order=asc")).json();
    expect(p1.data.map((r: any) => r.id)).toEqual([1, 3]);
    expect(typeof p1.meta.nextCursor).toBe("string");
    const p2 = await (await resource.request(`/?limit=2&sort=score&order=asc&after=${p1.meta.nextCursor}`)).json();
    expect(p2.data.map((r: any) => r.id)).toEqual([2]);
  });

  it("aggregate max of naive pg timestamp text normalizes to ISO", () => {
    const pg = getTableColumns(pgItems) as any;
    expect(formatMetricValue("max", pg.createdAt, "2026-12-19 11:06:24.56"))
      .toBe("2026-12-19T11:06:24.560Z");
  });

  it("D1 guard statement is batchable (prepared wrapper)", () => {
    const prepared: any[] = [];
    const mockDb: any = {
      run: (_query: any) => ({
        getQuery: () => ({ sql: "insert into honocube_write_guard (id, ok) select ?, 1", params: ["tok"] }),
      }),
      $client: {
        prepare: (text: string) => {
          const stmt = { text, bind: (...args: any[]) => ({ text, args }) };
          prepared.push(stmt);
          return stmt;
        },
      },
    };
    const adapter: any = createDrizzleAdapter(mockDb, { dialect: "sqlite", driver: "d1" });
    const stmt = adapter.guardStatement("honocube_write_guard", "tok", []);
    const preparedQuery = stmt._prepare();
    expect(preparedQuery.getQuery().params).toEqual(["tok"]);
    expect(preparedQuery.stmt.bind("tok")).toEqual({
      text: "insert into honocube_write_guard (id, ok) select ?, 1", args: ["tok"],
    });
    expect(prepared).toHaveLength(1);
  });
});
