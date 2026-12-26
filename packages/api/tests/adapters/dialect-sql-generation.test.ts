import { describe, it, expect } from "vitest";
import { sql, getTableColumns } from "drizzle-orm";
import {
  pgTable, integer as pgInt, text as pgText, timestamp as pgTs, PgDialect,
} from "drizzle-orm/pg-core";
import {
  mysqlTable, int as myInt, varchar as myVarchar, datetime as myDt, MySqlDialect,
} from "drizzle-orm/mysql-core";
import {
  sqliteTable, integer as sqInt, text as sqText, SQLiteSyncDialect,
} from "drizzle-orm/sqlite-core";
import { createDrizzleAdapter } from "../../src/data/drizzle.js";
import { buildDateBucketSql } from "../../src/kernel/date-buckets.js";
import {
  buildLikeCondition, buildFulltextCondition, buildTsvectorCondition,
  buildFts5Subquery, resolveSearchStrategy,
} from "../../src/data/search/engine.js";

/**
 * Always-on SQL-generation conformance for PostgreSQL/MySQL/SQLite:
 * the exact SQL text each dialect receives for buckets, search and
 * ordering, without needing a live server. Live behaviour is covered
 * by dialect-conformance.test.ts (gated by HONOCUBE_DIALECT).
 */
const pgItems = pgTable("items", {
  id: pgInt("id").primaryKey(), name: pgText("name"),
  score: pgInt("score"), createdAt: pgTs("created_at"),
  searchVector: pgText("search_vector"),
});
const myItems = mysqlTable("items", {
  id: myInt("id").primaryKey(), name: myVarchar("name", { length: 64 }),
  score: myInt("score"), createdAt: myDt("created_at"),
});
const sqItems = sqliteTable("items", {
  id: sqInt("id").primaryKey(), name: sqText("name"),
  score: sqInt("score"), createdAt: sqText("created_at"),
});
const pg = (expr: any) => new PgDialect().sqlToQuery(expr);
const my = (expr: any) => new MySqlDialect().sqlToQuery(expr);
const sq = (expr: any) => new SQLiteSyncDialect().sqlToQuery(expr);

describe("dialect SQL generation", () => {
  it("date buckets render identical label formats per dialect", () => {
    const pgCol = (getTableColumns(pgItems) as any).createdAt;
    const myCol = (getTableColumns(myItems) as any).createdAt;
    const sqCol = (getTableColumns(sqItems) as any).createdAt;
    expect(pg(buildDateBucketSql("postgresql", sql, pgCol, "week")).sql).toContain(`'IYYY-"W"IW'`);
    expect(my(buildDateBucketSql("mysql", sql, myCol, "week")).sql).toContain("'%x-W%v'");
    expect(sq(buildDateBucketSql("sqlite", sql, sqCol, "week")).sql).toContain("'-W'");
    for (const interval of ["year", "month", "day", "hour"] as const) {
      expect(pg(buildDateBucketSql("postgresql", sql, pgCol, interval)).sql).toBeTruthy();
      expect(my(buildDateBucketSql("mysql", sql, myCol, interval)).sql).toBeTruthy();
      expect(sq(buildDateBucketSql("sqlite", sql, sqCol, interval)).sql).toBeTruthy();
    }
    expect(pg(buildDateBucketSql("postgresql", sql, pgCol, "month")).sql).toContain("'YYYY-MM'");
    expect(my(buildDateBucketSql("mysql", sql, myCol, "month")).sql).toContain("'%Y-%m'");
    expect(sq(buildDateBucketSql("sqlite", sql, sqCol, "month")).sql).toContain("'%Y-%m'");
  });

  it("LIKE is ILIKE on pg, escaped LIKE elsewhere", () => {
    const pgQ = pg(buildLikeCondition((getTableColumns(pgItems) as any).name, "a%b_c", sql, "postgresql"));
    expect(pgQ.sql).toContain("ILIKE");
    expect(pgQ.params).toEqual(["%a\\%b\\_c%"]);
    const myQ = my(buildLikeCondition((getTableColumns(myItems) as any).name, "a%b", sql, "mysql"));
    expect(myQ.sql).toContain("LIKE");
    expect(myQ.sql).not.toContain("ILIKE");
    expect(myQ.sql).toContain("ESCAPE '\\\\'");
    const sqQ = sq(buildLikeCondition((getTableColumns(sqItems) as any).name, "a%b", sql, "sqlite"));
    expect(sqQ.sql).toContain("ESCAPE '\\'");
  });

  it("MySQL fulltext renders MATCH AGAINST boolean mode with sanitized terms", () => {
    const cols = getTableColumns(myItems) as any;
    const q = my(buildFulltextCondition(["name"], 'widg +evil* "x"', cols, sql));
    expect(q.sql).toContain("MATCH");
    expect(q.sql).toContain("AGAINST");
    expect(q.sql).toContain("IN BOOLEAN MODE");
    expect(q.params).toEqual(["+widg* +evil* +x*"]);
    expect(buildFulltextCondition(["name"], "!!!", cols, sql)).toBeNull();
  });

  it("pg tsvector and sqlite fts5 conditions render", () => {
    const pgCols = getTableColumns(pgItems) as any;
    const tsQ = pg(buildTsvectorCondition({ language: "english" }, ["name"], "widget", pgCols, sql));
    expect(tsQ.sql).toContain("to_tsvector");
    expect(tsQ.sql).toContain("websearch_to_tsquery");
    const ftsQ = sq(buildFts5Subquery("items_fts", "widget*", undefined, ["name"], sql));
    expect(ftsQ.sql).toContain("items_fts MATCH");
    expect(ftsQ.params).toEqual(["widget*"]);
  });

  it("search strategy matrix validates dialect pairing", () => {
    const matrix: Array<[any, any, string | null]> = [
      [{ fields: ["name"], strategy: "fts5", virtualTable: { tableName: "x" } }, "sqlite", "fts5"],
      [{ fields: ["name"], strategy: "fts5", virtualTable: { tableName: "x" } }, "mysql", null],
      [{ fields: ["name"], strategy: "tsvector" }, "postgresql", "tsvector"],
      [{ fields: ["name"], strategy: "tsvector" }, "sqlite", null],
      [{ fields: ["name"], strategy: "fulltext" }, "mysql", "fulltext"],
      [{ fields: ["name"], strategy: "fulltext" }, "postgresql", null],
      [{ fields: ["name"], strategy: "like" }, "mysql", "like"],
      [{ fields: ["name"] }, "postgresql", "like"],
      [{ fields: ["name"], fulltext: true }, "mysql", "fulltext"],
      [{ fields: ["name"], tsvector: {} }, "postgresql", "tsvector"],
    ];
    for (const [config, dialect, want] of matrix) {
      if (want === null) expect(() => resolveSearchStrategy(config, dialect)).toThrow(/INVALID|requires/);
      else expect(resolveSearchStrategy(config, dialect)).toBe(want);
    }
  });

  it("orderBy NULL placement renders per dialect; limit/offset shapes", async () => {
    const capture = () => {
      const calls: any = { orderBy: [], limit: undefined, offset: undefined };
      const queryObj: any = {
        where: () => queryObj,
        orderBy: (...clauses: any[]) => { calls.orderBy = clauses; return queryObj; },
        limit: (v: any) => { calls.limit = v; return queryObj; },
        offset: (v: any) => { calls.offset = v; return queryObj; },
        then: (resolve: any) => resolve([]),
      };
      const db: any = { select: () => ({ from: () => ({ $dynamic: () => queryObj }) }) };
      return { db, calls };
    };

    // pg: NULLS LAST syntax
    {
      const { db, calls } = capture();
      const adapter: any = createDrizzleAdapter(db, { dialect: "postgresql", driver: "postgres-js" });
      await adapter.findMany(pgItems, { orderBy: [{ field: "score", direction: "asc", nulls: "last" }], limit: 0 });
      expect(pg(calls.orderBy[0]).sql).toContain("nulls last");
      expect(calls.limit).toBe(0);
    }
    // mysql: (col IS NULL) leading key + offset-without-limit LIMIT max
    {
      const { db, calls } = capture();
      const adapter: any = createDrizzleAdapter(db, { dialect: "mysql", driver: "mysql2" });
      await adapter.findMany(myItems, { orderBy: [{ field: "score", direction: "desc", nulls: "first" }], offset: 5 });
      expect(my(calls.orderBy[0]).sql).toContain("is null");
      expect(my(calls.limit).sql).toContain("18446744073709551615");
      expect(calls.offset).toBe(5);
    }
    // sqlite: NULLS FIRST syntax + LIMIT -1 for offset-only
    {
      const { db, calls } = capture();
      const adapter: any = createDrizzleAdapter(db, { dialect: "sqlite", driver: "libsql" });
      await adapter.findMany(sqItems, { orderBy: [{ field: "score", direction: "desc", nulls: "first" }], offset: 5 });
      expect(sq(calls.orderBy[0]).sql).toContain("nulls first");
      expect(sq(calls.limit).sql).toContain("-1");
    }
  });
});
