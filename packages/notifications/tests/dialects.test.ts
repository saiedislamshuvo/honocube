import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tenantScope } from "@honocube/contracts";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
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
import {
  createDrizzleNotificationStore,
  createDrizzleNotificationRuleStore,
} from "../src/drizzle.js";
import {
  declareNotificationTable as sqliteNotifications,
  declareNotificationRuleTable as sqliteRules,
} from "../src/schema/sqlite.js";
import {
  declareNotificationTable as postgresNotifications,
  declareNotificationRuleTable as postgresRules,
} from "../src/schema/postgres.js";
import {
  declareNotificationTable as mysqlNotifications,
  declareNotificationRuleTable as mysqlRules,
} from "../src/schema/mysql.js";
import { createNotificationsPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for notifications.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("notifications", "sqlite", "declareNotificationTable", sqliteNotifications()),
  deriveTableGist("notifications", "postgresql", "declareNotificationTable", postgresNotifications()),
  deriveTableGist("notifications", "mysql", "declareNotificationTable", mysqlNotifications()),
  deriveTableGist("notifications", "sqlite", "declareNotificationRuleTable", sqliteRules()),
  deriveTableGist("notifications", "postgresql", "declareNotificationRuleTable", postgresRules()),
  deriveTableGist("notifications", "mysql", "declareNotificationRuleTable", mysqlRules()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("notifications table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_notifications-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("epoch-ms is bigint and JSON native on pg/mysql; no TEXT PRIMARY KEY (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain('"created_at" bigint NOT NULL');
    expect(gistSql("postgresql")).toContain('"data" jsonb');
    expect(gistSql("postgresql")).toContain('"read" boolean NOT NULL DEFAULT false');
    expect(gistSql("mysql")).toContain("`created_at` bigint NOT NULL");
    expect(gistSql("mysql")).toContain("`data` json");
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`id` varchar(64) PRIMARY KEY");
  });

  it("adapter fails fast on a table missing required columns; plugin store is explicit", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleNotificationStore({ db: {}, table })).toThrow(
      /notification store: table is missing required column/
    );
    expect(() => createNotificationsPlugin({} as any)).toThrow(
      /store and ruleStore are required/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

// Beyond int32: the epoch-ms overflow trap this phase fixes.
const CREATED = 1766570400000;
const notification = {
  id: "n1",
  recipientId: "user-a",
  ruleId: "r1",
  title: "Big order",
  body: "Total 500",
  severity: "warning" as const,
  resource: "orders",
  recordId: "9",
  data: { total: 500 },
  read: false,
  createdAt: CREATED,
  tenantId: "tenant-a",
};
const rule = {
  id: "r1",
  name: "High value",
  enabled: true,
  resource: "orders",
  event: "create",
  conditions: [{ field: "total", operator: "greater_than" as const, value: 100 }],
  matchAll: true,
  audience: { type: "role" as const, role: "admin" },
  template: { title: "Big order", body: "Total {{total}}", severity: "warning" as const },
  channels: [{ type: "in_app" as const }],
  tenantId: "tenant-a",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`notifications adapters — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL and round-trips tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const store = createDrizzleNotificationStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresNotifications() : sqliteNotifications(),
      });
      const ruleStore = createDrizzleNotificationRuleStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresRules() : sqliteRules(),
      });

      await store.add(notification);
      await store.add({ ...notification, id: "n2", tenantId: "tenant-b", createdAt: CREATED + 1000 });
      const mine = await store.get("n1", tenantScope("tenant-a"), "user-a");
      expect(mine?.data).toEqual({ total: 500 });
      expect(mine?.createdAt).toBe(CREATED);
      expect(mine?.read).toBe(false);
      expect(await store.get("n1", tenantScope("tenant-b"), "user-a")).toBeUndefined();
      expect(await store.count!(tenantScope("tenant-a"), "user-a", { read: false })).toBe(1);
      expect(await store.markAllAsRead(tenantScope("tenant-a"), "user-a")).toBe(1);
      expect((await store.get("n1", tenantScope("tenant-a"), "user-a"))?.read).toBe(true);
      expect((await store.list(tenantScope("tenant-b"), "user-a"))[0]?.read).toBe(false);

      await ruleStore.add(rule, tenantScope("tenant-a"));
      const got = await ruleStore.get("r1", tenantScope("tenant-a"));
      expect(got?.conditions).toEqual(rule.conditions);
      expect(got?.template).toEqual(rule.template);
      expect(got?.channels).toEqual(rule.channels);
      expect(got?.audience).toEqual(rule.audience);
      expect(got?.matchAll).toBe(true);
      expect(got?.enabled).toBe(true);
      expect(await ruleStore.list(tenantScope("tenant-a"), "orders")).toHaveLength(1);
      expect(await ruleStore.get("r1", tenantScope("tenant-b"))).toBeUndefined();
    });
  });
}

describe("notifications adapters — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_notifications (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, rule_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info', resource TEXT, record_id TEXT,
      payload TEXT, is_read INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL, org_id TEXT
    )`);
    const table = sqliteTable("legacy_notifications", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id").notNull(),
      ruleId: text("rule_id"),
      title: text("title").notNull(),
      body: text("body").notNull(),
      severity: text("severity").notNull(),
      resource: text("resource"),
      recordId: text("record_id"),
      payload: text("payload"),
      isRead: integer("is_read").notNull(),
      ts: integer("ts").notNull(),
      orgId: text("org_id"),
    });
    const store = createDrizzleNotificationStore({
      db: harness!.db,
      table,
      columns: { recipientId: "ownerId", data: "payload", read: "isRead", createdAt: "ts", tenantId: "orgId" },
    });
    await store.add(notification);
    const mine = await store.get("n1", tenantScope("tenant-a"), "user-a");
    expect(mine?.data).toEqual({ total: 500 });
    expect(mine?.createdAt).toBe(CREATED);
    // Plain-integer read column: boolean shaped to 0/1.
    expect(await store.count!(tenantScope("tenant-a"), "user-a", { read: false })).toBe(1);
    expect(await store.markAsRead("n1", tenantScope("tenant-a"), "user-a")).toBe(true);
    expect((await store.get("n1", tenantScope("tenant-a"), "user-a"))?.read).toBe(true);
  });
});

describe("notifications adapters — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert/select with native JSON, boolean and bigint epoch params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let inserted = false;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (sqlText.startsWith("insert")) inserted = true;
      // Existence check before the insert sees an empty table.
      if (method === "all" && !inserted) return { rows: [] };
      if (method === "all" && sqlText.includes("notification_rules")) {
        return { rows: [[
          "r1", "High value", null, 1, "orders", "create",
          rule.conditions, rule.audience, 1, rule.template, rule.channels, "tenant-a",
        ]] };
      }
      if (method === "all") {
        return { rows: [[
          "n1", "user-a", "r1", "Big order", "Total 500", "warning", "orders", "9",
          { total: 500 }, 0, CREATED, "tenant-a",
        ]] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleNotificationStore({ db, table: mysqlNotifications() });
    await store.add(notification);
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`notifications`");
    expect(insert.params).toContain(JSON.stringify({ total: 500 }));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify({ total: 500 })));
    expect(insert.params).toContain(CREATED);
    const mine = await store.get("n1", tenantScope("tenant-a"), "user-a");
    expect(mine?.data).toEqual({ total: 500 });
    expect(mine?.createdAt).toBe(CREATED);
    expect(mine?.read).toBe(false);

    const ruleStore = createDrizzleNotificationRuleStore({ db, table: mysqlRules() });
    const got = await ruleStore.get("r1", tenantScope("tenant-a"));
    expect(got?.template).toEqual(rule.template);
    expect(got?.matchAll).toBe(true);
  });

  it("markAllAsRead reads the count from the mysql2 [header, fields] tuple", async () => {
    // Live-MySQL regression: Drizzle/mysql2 resolves an UPDATE to
    // [ResultSetHeader, fields]; reading .affectedRows off the tuple
    // reported 0 for a landed update.
    const chain: any = {
      set: () => chain,
      $dynamic: () => chain,
      where: () => Promise.resolve([{ affectedRows: 2, insertId: 0 }, []]),
    };
    const db = { update: () => chain };
    const store = createDrizzleNotificationStore({ db, table: mysqlNotifications() });
    expect(await store.markAllAsRead(tenantScope("tenant-a"), "user-a")).toBe(2);
  });
});
