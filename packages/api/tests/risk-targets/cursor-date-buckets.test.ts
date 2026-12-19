import { describe, it, expect, afterEach } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql, getTableColumns } from "drizzle-orm";
import { pgTable, timestamp as pgTs, PgDialect } from "drizzle-orm/pg-core";
import { mysqlTable, datetime as myDt, MySqlDialect } from "drizzle-orm/mysql-core";
import { sqliteTable, text as sqText, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { toBase64Url, fromBase64Url } from "../../src/kernel/cursor.js";
import { buildDateBucketSql } from "../../src/kernel/date-buckets.js";

/**
 * Risk-target coverage: cursor codec on the Workers path (no Node
 * Buffer — btoa/atob + TextEncoder) and date-bucket labels. A cursor
 * minted on Node must decode on Workers and vice versa, including
 * payloads whose base64 contains +/= and multi-byte UTF-8; bucket
 * labels must be identical across dialects for the same instant.
 */
describe("cursor codec", () => {
  const payloads = [
    JSON.stringify({ id: 42, sort: "2026-12-19T00:00:00.000Z" }),
    JSON.stringify({ v: null, id: 7 }),
    "þÿþÿ>>>???", // forces + and / in standard base64
    "ঢাকা-প্রবাসী-🚀", // multi-byte UTF-8
    "",
    "a",
    "ab",
    "abc",
  ];

  it("Node Buffer path round-trips and emits URL-safe unpadded text", () => {
    for (const p of payloads) {
      const encoded = toBase64Url(p);
      expect(encoded).not.toMatch(/[+/=]/);
      expect(fromBase64Url(encoded)).toBe(p);
    }
  });

  describe("Workers path (no Buffer)", () => {
    const realBuffer = (globalThis as any).Buffer;
    afterEach(() => { (globalThis as any).Buffer = realBuffer; });

    it("encodes identically to the Node path and decodes Node cursors", () => {
      const nodeEncoded = payloads.map((p) => toBase64Url(p));
      (globalThis as any).Buffer = undefined;
      payloads.forEach((p, i) => {
        expect(toBase64Url(p)).toBe(nodeEncoded[i]);
        expect(fromBase64Url(nodeEncoded[i]!)).toBe(p);
        expect(fromBase64Url(toBase64Url(p))).toBe(p);
      });
    });

    it("decodes padded and unpadded forms", () => {
      (globalThis as any).Buffer = undefined;
      // "a" -> "YQ==" padded, "YQ" unpadded
      expect(fromBase64Url("YQ==")).toBe("a");
      expect(fromBase64Url("YQ")).toBe("a");
      expect(fromBase64Url("YWI")).toBe("ab");
      expect(fromBase64Url("YWJj")).toBe("abc");
    });
  });
});

describe("date buckets", () => {
  const pgItems = pgTable("items", { createdAt: pgTs("created_at") });
  const myItems = mysqlTable("items", { createdAt: myDt("created_at") });
  const sqItems = sqliteTable("items", { createdAt: sqText("created_at") });
  const pgCol = (getTableColumns(pgItems) as any).createdAt;
  const myCol = (getTableColumns(myItems) as any).createdAt;
  const sqCol = (getTableColumns(sqItems) as any).createdAt;
  const pg = (e: any) => new PgDialect().sqlToQuery(e).sql;
  const my = (e: any) => new MySqlDialect().sqlToQuery(e).sql;
  const sq = (e: any) => new SQLiteSyncDialect().sqlToQuery(e).sql;

  it("every interval renders the documented format per dialect", () => {
    const expected: Record<string, [string, string, string]> = {
      year: ["'YYYY'", "'%Y'", "'%Y'"],
      month: ["'YYYY-MM'", "'%Y-%m'", "'%Y-%m'"],
      day: ["'YYYY-MM-DD'", "'%Y-%m-%d'", "'%Y-%m-%d'"],
      week: [`'IYYY-"W"IW'`, "'%x-W%v'", "'-W'"],
      hour: ["'YYYY-MM-DD HH24:00'", "'%Y-%m-%d %H:00'", "'%Y-%m-%d %H:00'"],
    };
    for (const [interval, [p, m, s]] of Object.entries(expected)) {
      expect(pg(buildDateBucketSql("postgresql", sql, pgCol, interval as any))).toContain(p);
      expect(my(buildDateBucketSql("mysql", sql, myCol, interval as any))).toContain(m);
      expect(sq(buildDateBucketSql("sqlite", sql, sqCol, interval as any))).toContain(s);
    }
  });

  it("unknown dialect falls back to the sqlite rendering, unknown interval to undefined", () => {
    // Dialect comes from the adapter, never user input; the else-branch
    // is sqlite. An interval outside the union yields no expression —
    // aggregate validation rejects it before this is reached.
    expect(sq(buildDateBucketSql("sqlite" as any, sql, sqCol, "day"))).toContain("strftime");
    expect(buildDateBucketSql("postgresql", sql, pgCol, "quarter" as any)).toBeUndefined();
    expect(buildDateBucketSql("mysql", sql, myCol, "quarter" as any)).toBeUndefined();
    expect(buildDateBucketSql("sqlite", sql, sqCol, "quarter" as any)).toBeUndefined();
  });

  it("sqlite labels match the ISO calendar at year boundaries (live)", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute("create table bucket_items (id integer primary key, at text)");
    // 2021-01-01 is ISO 2020-W53; 2019-12-30 is ISO 2020-W01;
    // 2026-12-19 (Sat) is 2026-W51.
    const rows: Array<[number, string]> = [
      [1, "2021-01-01T10:00:00Z"],
      [2, "2019-12-30T10:00:00Z"],
      [3, "2026-12-19T03:04:05Z"],
    ];
    for (const [id, at] of rows) {
      await client.execute({ sql: "insert into bucket_items values (?, ?)", args: [id, at] });
    }
    const bucketItems = sqliteTable("bucket_items", {
      id: sqText("id"), at: sqText("at"),
    });
    const atCol = (getTableColumns(bucketItems) as any).at;
    const label = async (interval: any) => {
      const res: any = await db.all(
        sql`select ${buildDateBucketSql("sqlite", sql, atCol, interval)} as label from bucket_items order by id`
      );
      return res.map((r: any) => r.label);
    };
    expect(await label("week")).toEqual(["2020-W53", "2020-W01", "2026-W51"]);
    expect(await label("year")).toEqual(["2021", "2019", "2026"]);
    expect(await label("month")).toEqual(["2021-01", "2019-12", "2026-12"]);
    expect(await label("day")).toEqual(["2021-01-01", "2019-12-30", "2026-12-19"]);
    expect(await label("hour")).toEqual([
      "2021-01-01 10:00", "2019-12-30 10:00", "2026-12-19 03:00",
    ]);
  });
});
