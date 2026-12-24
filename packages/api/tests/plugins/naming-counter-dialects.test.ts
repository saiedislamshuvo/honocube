import { describe, it, expect, afterAll } from "vitest";
import {
  createSqliteNamingCounter,
  declareSqliteNamingCounterTable,
} from "../../src/schema/sqlite.js";
import {
  createPostgresNamingCounter,
  declarePostgresNamingCounterTable,
} from "../../src/schema/postgres.js";
import { createMysqlNamingCounter } from "../../src/schema/mysql.js";
import { kernelTableGists } from "../../src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
  type SimulatedStatement,
} from "../fixtures/dialect-harness.js";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

/**
 * Naming-counter adapter dialect matrix (table-ports Phase 1):
 * sqlite/pglite/miniflare live, mysql SIMULATED/SQL-generation only
 * (packet handler implementing LAST_INSERT_ID semantics).
 */

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const req = (over: Record<string, unknown> = {}) => ({
  prefix: "INV-",
  suffix: "",
  seriesKey: "INV-",
  ...over,
});

async function runScenario(counter: any) {
  expect(await counter.getNext(req())).toBe(1);
  expect(await counter.getNext(req())).toBe(2);
  // Tenant partitioning.
  expect(await counter.getNext(req({ tenantId: "t1" }))).toBe(1);
  expect(await counter.getNext(req({ tenantId: "t1" }))).toBe(2);
  // Same prefix, different suffix = different series (port signature fix).
  expect(
    await counter.getNext(req({ suffix: "-BD", seriesKey: "INV-\n-BD" }))
  ).toBe(1);
  // Seed raises the floor, never lowers it.
  await counter.seed({ series: "INV-", value: 100 });
  expect(await counter.getNext(req())).toBe(101);
  await counter.seed({ series: "INV-", value: 50 });
  expect(await counter.getNext(req())).toBe(102);
  await counter.seed({ tenantId: "t1", series: "INV-", value: 9 });
  expect(await counter.getNext(req({ tenantId: "t1" }))).toBe(10);
}

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  describe(`naming counter — ${dialectLabel(dialect)}`, () => {
    it("allocates atomically per tenant/series on the gist table", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed`);
        return;
      }
      harnesses.push(harness);
      const gist = kernelTableGists().find(
        (g) =>
          g.feature === "naming-counter" &&
          g.dialect === (dialect === "d1" ? "sqlite" : dialect)
      )!;
      await harness.execSql(gist.sql);
      const counter =
        dialect === "postgresql"
          ? createPostgresNamingCounter({
              db: harness.db,
              table: declarePostgresNamingCounterTable(),
            })
          : dialect === "d1"
            ? createSqliteNamingCounter(harness.client, {
                table: declareSqliteNamingCounterTable(),
              })
            : createSqliteNamingCounter({
                db: harness.db,
                table: declareSqliteNamingCounterTable(),
              });
      await runScenario(counter);
    });
  });
}

describe("naming counter — renamed table via columns mapping (sqlite live)", () => {
  it("allocates against an existing renamed counter table", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE seq (
      org TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL,
      current_value INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (org, kind))`);
    const seq = sqliteTable("seq", {
      org: text("org").notNull().default(""),
      kind: text("kind").notNull(),
      currentValue: integer("current_value").notNull().default(0),
    });
    const counter = createSqliteNamingCounter({
      db: harness!.db,
      table: seq as any,
      columns: { tenantId: "org", series: "kind", value: "currentValue" },
    });
    await runScenario(counter);
  });
});

describe("naming counter — mysql (SIMULATED, SQL-generation only)", () => {
  it("allocates via LAST_INSERT_ID packet and seeds via GREATEST", async () => {
    const rows = new Map<string, number>();
    const handler = ({ sql, params }: SimulatedStatement) => {
      const text = sql.trim().toLowerCase();
      if (text.includes("last_insert_id")) {
        const [tenant, series] = params as [string, string];
        const key = `${tenant}\n${series}`;
        const next = (rows.get(key) ?? 0) + 1;
        rows.set(key, next);
        return { affectedRows: next === 1 ? 1 : 2, insertId: next };
      }
      if (text.includes("greatest")) {
        const [tenant, series, value] = params as [string, string, number];
        const key = `${tenant}\n${series}`;
        rows.set(key, Math.max(rows.get(key) ?? 0, value));
        return { affectedRows: 1, insertId: 0 };
      }
      throw new Error(`simulated mysql: unhandled statement: ${sql}`);
    };
    const harness = await setupDialect("mysql", { mysqlHandler: handler });
    harnesses.push(harness!);
    const counter = createMysqlNamingCounter(harness!.db);
    await runScenario(counter);
    const statements = (harness!.client as any).statements as SimulatedStatement[];
    expect(statements[0].sql).toContain(
      "on duplicate key update `value` = last_insert_id(`value` + 1)"
    );
  });
});
