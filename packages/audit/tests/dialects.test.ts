import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { pgTable, text as pgText, jsonb, timestamp } from "drizzle-orm/pg-core";
import { drizzle as drizzleMysqlProxy } from "drizzle-orm/mysql-proxy";
// Shared Phase 0 foundation: gist derivation + dialect harness live
// with the kernel package; plugin tests reuse them (dev-time only,
// no runtime dependency on @honocube/api).
import {
  deriveTableGist,
  renderTableGistsMarkdown,
} from "../../api/src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
} from "../../api/tests/fixtures/dialect-harness.js";
import { createDrizzleAuditLogStore } from "../src/drizzle.js";
import { declareAuditTable as declareSqlite } from "../src/schema/sqlite.js";
import { declareAuditTable as declarePostgres } from "../src/schema/postgres.js";
import { declareAuditTable as declareMysql } from "../src/schema/mysql.js";

/**
 * Table-ports Phase 2 dialect matrix for audit.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("audit", "sqlite", "declareAuditTable", declareSqlite()),
  deriveTableGist("audit", "postgresql", "declareAuditTable", declarePostgres()),
  deriveTableGist("audit", "mysql", "declareAuditTable", declareMysql()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("audit table gists", () => {
  it("shipped schema SQL and docs partial match the factory derivation", () => {
    for (const [dialect, label] of [
      ["sqlite", "sqlite"],
      ["postgresql", "postgres"],
      ["mysql", "mysql"],
    ] as const) {
      const file = readFileSync(resolve(here, `../schema/${label}.sql`), "utf8");
      expect(file).toContain(gistSql(dialect));
      expect(file).toContain("do not edit by hand");
    }
    const partial = readFileSync(
      resolve(here, "../../../apps/docs/docs/guides/_audit-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("mysql gist has no TEXT PRIMARY KEY; pg gist is jsonb/timestamptz (SIMULATED tier shape)", () => {
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`id` varchar(64) PRIMARY KEY");
    expect(gistSql("mysql")).toContain("`diff` json");
    // UTC instant: datetime(3), never session-TZ timestamp (live-verified).
    expect(gistSql("mysql")).toContain("`timestamp` datetime(3) NOT NULL");
    expect(gistSql("postgresql")).toContain('"diff" jsonb');
    expect(gistSql("postgresql")).toContain('"timestamp" timestamptz NOT NULL');
  });

  it("adapter fails fast on a table missing required columns", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleAuditLogStore({ db: {}, table })).toThrow(
      /audit log store: table is missing required column/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const entry = {
  id: "a1",
  resource: "posts",
  recordId: "1",
  action: "update" as const,
  actorId: "u9",
  tenantId: "tenant-a",
  source: "kernel" as const,
  diff: [{ field: "title", from: "a", to: "b" }],
  oldData: { title: "a" },
  newData: { title: "b" },
  metadata: { via: "test" },
  timestamp: "2026-12-24T10:00:00.000Z",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`audit adapter — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL and round-trips entries tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const table = dialect === "postgresql" ? declarePostgres() : declareSqlite();
      const store = createDrizzleAuditLogStore({ db: harness.db, table });

      await store.record(entry);
      await store.record({
        ...entry,
        id: "a2",
        tenantId: "tenant-b",
        timestamp: "2026-12-24T11:00:00.000Z",
      });

      const mine = await store.getEntry("a1", tenantScope("tenant-a"));
      expect(mine?.diff).toEqual(entry.diff);
      expect(mine?.newData).toEqual({ title: "b" });
      expect(mine?.metadata).toEqual({ via: "test" });
      expect(mine?.timestamp).toBe(entry.timestamp);
      expect(mine?.source).toBe("kernel");
      // Cross-tenant reads as absent.
      expect(await store.getEntry("a1", tenantScope("tenant-b"))).toBeUndefined();
      expect(await store.getEntries(tenantScope("tenant-a"))).toHaveLength(1);
      expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(2);
      expect(
        await store.getRecordTrail("posts", "1", tenantScope("tenant-a"))
      ).toHaveLength(1);
      const ranged = await store.getEntries(SYSTEM_TENANT_SCOPE, {
        startDate: "2026-12-24T10:30:00.000Z",
      });
      expect(ranged.map((e) => e.id)).toEqual(["a2"]);

      await store.clear(tenantScope("tenant-a"));
      expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    });
  });
}

describe("audit adapter — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_audit (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, actor_id TEXT, impersonator_id TEXT, origin TEXT,
      org_id TEXT, diff TEXT, old_data TEXT, new_data TEXT, metadata TEXT,
      ip TEXT, user_agent TEXT, created_at TEXT NOT NULL
    )`);
    const table = sqliteTable("legacy_audit", {
      id: text("id").primaryKey(),
      resource: text("resource").notNull(),
      recordId: text("record_id").notNull(),
      action: text("action").notNull(),
      actorId: text("actor_id"),
      impersonatorId: text("impersonator_id"),
      origin: text("origin"),
      orgId: text("org_id"),
      diff: text("diff"),
      oldData: text("old_data"),
      newData: text("new_data"),
      metadata: text("metadata"),
      ip: text("ip"),
      userAgent: text("user_agent"),
      createdAt: text("created_at").notNull(),
    });
    const store = createDrizzleAuditLogStore({
      db: harness!.db,
      table,
      columns: { tenantId: "orgId", source: "origin", timestamp: "createdAt" },
    });
    await store.record(entry);
    const mine = await store.getEntry("a1", tenantScope("tenant-a"));
    expect(mine?.tenantId).toBe("tenant-a");
    expect(mine?.source).toBe("kernel");
    expect(mine?.diff).toEqual(entry.diff);
  });

  it("legacy table without source/tenant columns fails closed", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE old_audit (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, actor_id TEXT, impersonator_id TEXT,
      diff TEXT, old_data TEXT, new_data TEXT, metadata TEXT,
      ip TEXT, user_agent TEXT, timestamp TEXT NOT NULL
    )`);
    const table = sqliteTable("old_audit", {
      id: text("id").primaryKey(),
      resource: text("resource").notNull(),
      recordId: text("record_id").notNull(),
      action: text("action").notNull(),
      actorId: text("actor_id"),
      impersonatorId: text("impersonator_id"),
      diff: text("diff"),
      oldData: text("old_data"),
      newData: text("new_data"),
      metadata: text("metadata"),
      ip: text("ip"),
      userAgent: text("user_agent"),
      timestamp: text("timestamp").notNull(),
    });
    const store = createDrizzleAuditLogStore({ db: harness!.db, table });
    await store.record(entry);
    expect(await store.getEntries(tenantScope("tenant-a"))).toHaveLength(0);
    expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    await store.clear(tenantScope("tenant-a"));
    expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
  });
});

describe("audit adapter — postgresql native jsonb (live)", () => {
  it("stores diff as a jsonb array, not a JSON string scalar", { timeout: 60_000 }, async (ctx) => {
    const harness = await setupDialect("postgresql");
    if (!harness) {
      ctx.skip("postgresql via pglite (live) driver not installed (scratch-only dependency)");
      return;
    }
    harnesses.push(harness);
    await harness.execSql(gistSql("postgresql"));
    const table = pgTable("audit_logs", {
      id: pgText("id").primaryKey(),
      resource: pgText("resource").notNull(),
      recordId: pgText("record_id").notNull(),
      action: pgText("action").notNull(),
      actorId: pgText("actor_id"),
      impersonatorId: pgText("impersonator_id"),
      source: pgText("source"),
      tenantId: pgText("tenant_id"),
      diff: jsonb("diff"),
      oldData: jsonb("old_data"),
      newData: jsonb("new_data"),
      metadata: jsonb("metadata"),
      ip: pgText("ip"),
      userAgent: pgText("user_agent"),
      timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" }).notNull(),
    });
    const store = createDrizzleAuditLogStore({ db: harness.db, table });
    await store.record(entry);
    const raw = await harness.client.query(
      `SELECT jsonb_typeof(diff) AS kind FROM audit_logs WHERE id = 'a1'`
    );
    expect(raw.rows[0].kind).toBe("array");
  });
});

describe("audit adapter — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert/select with native JSON and Date timestamp params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (method === "all") {
        return {
          rows: [[
            "a1", "posts", "1", "update", "u9", null, "kernel", "tenant-a",
            entry.diff, entry.oldData, entry.newData, entry.metadata,
            null, null, entry.timestamp.replace("T", " ").replace("Z", ""),
          ]],
        };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleAuditLogStore({ db, table: declareMysql() });
    await store.record(entry);
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`audit_logs`");
    // Native json column: drizzle serializes the value itself; the
    // adapter must not pre-stringify into a JSON string scalar.
    expect(insert.params).toContain(JSON.stringify(entry.diff));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(entry.diff)));
    // Date-mode timestamp column receives a formatted date param.
    expect(insert.params).toContain("2026-12-24 10:00:00.000");

    const mine = await store.getEntry("a1", tenantScope("tenant-a"));
    expect(mine?.diff).toEqual(entry.diff);
    expect(mine?.timestamp).toBe(entry.timestamp);
  });
});
