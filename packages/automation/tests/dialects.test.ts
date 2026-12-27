import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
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
  createDrizzleAutomationRuleStore,
  createDrizzleAutomationRunStore,
} from "../src/drizzle.js";
import {
  declareAutomationRuleTable as sqliteRules,
  declareAutomationRunTable as sqliteRuns,
} from "../src/schema/sqlite.js";
import {
  declareAutomationRuleTable as postgresRules,
  declareAutomationRunTable as postgresRuns,
} from "../src/schema/postgres.js";
import {
  declareAutomationRuleTable as mysqlRules,
  declareAutomationRunTable as mysqlRuns,
} from "../src/schema/mysql.js";
import { createAutomationPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for automation.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("automation", "sqlite", "declareAutomationRuleTable", sqliteRules()),
  deriveTableGist("automation", "postgresql", "declareAutomationRuleTable", postgresRules()),
  deriveTableGist("automation", "mysql", "declareAutomationRuleTable", mysqlRules()),
  deriveTableGist("automation", "sqlite", "declareAutomationRunTable", sqliteRuns()),
  deriveTableGist("automation", "postgresql", "declareAutomationRunTable", postgresRuns()),
  deriveTableGist("automation", "mysql", "declareAutomationRunTable", mysqlRuns()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("automation table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_automation-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("run timestamp is bigint epoch-ms and JSON native on pg/mysql (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain('"timestamp" bigint NOT NULL');
    expect(gistSql("postgresql")).toContain('"actions" jsonb NOT NULL');
    expect(gistSql("mysql")).toContain("`timestamp` bigint NOT NULL");
    expect(gistSql("mysql")).toContain("`actions` json NOT NULL");
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
  });

  it("adapter fails fast on missing columns; plugin stores are explicit", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleAutomationRuleStore({ db: {}, table })).toThrow(
      /automation rule store: table is missing required column/
    );
    expect(() => createAutomationPlugin({} as any)).toThrow(
      /ruleStore and runStore are required/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

// Beyond int32: the epoch-ms overflow trap this phase fixes.
const TIMESTAMP = 1766570400000;
const rule = {
  id: "auto-1",
  name: "Escalate urgent",
  enabled: true,
  resource: "tickets",
  event: "create" as const,
  conditions: [{ field: "priority", operator: "equals" as const, value: "urgent" }],
  matchAll: false,
  actions: [{ type: "update_field" as const, target: "status", value: "escalated" }],
  tenantId: "tenant-a",
};
const run = {
  id: "run-1",
  ruleId: "auto-1",
  ruleName: "Escalate urgent",
  triggerEvent: "create",
  resource: "tickets",
  recordId: "7",
  status: "success" as const,
  timestamp: TIMESTAMP,
  actionsExecuted: 1,
  actionDetails: [{ type: "update_field", success: true, result: { updated: true } }],
  tenantId: "tenant-a",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`automation adapters — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL and round-trips tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const ruleStore = createDrizzleAutomationRuleStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresRules() : sqliteRules(),
      });
      const runStore = createDrizzleAutomationRunStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresRuns() : sqliteRuns(),
      });

      await ruleStore.add(rule, tenantScope("tenant-a"));
      const got = await ruleStore.get("auto-1", tenantScope("tenant-a"));
      expect(got?.conditions).toEqual(rule.conditions);
      expect(got?.actions).toEqual(rule.actions);
      expect(got?.matchAll).toBe(false);
      expect(got?.enabled).toBe(true);
      expect(await ruleStore.list(tenantScope("tenant-a"), "tickets")).toHaveLength(1);
      expect(await ruleStore.get("auto-1", tenantScope("tenant-b"))).toBeUndefined();

      await runStore.record(run as any);
      await runStore.record({ ...run, id: "run-2", tenantId: "tenant-b", timestamp: TIMESTAMP + 1000 } as any);
      const logs = await runStore.list(tenantScope("tenant-a"));
      expect(logs).toHaveLength(1);
      expect(logs[0]?.timestamp).toBe(TIMESTAMP);
      expect(logs[0]?.actionDetails).toEqual(run.actionDetails);
      await runStore.clear(tenantScope("tenant-a"));
      expect(await runStore.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    });
  });
}

describe("automation adapters — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_runs (
      id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL,
      trigger_event TEXT NOT NULL, resource TEXT NOT NULL, record_id TEXT,
      status TEXT NOT NULL, ts INTEGER NOT NULL, executed INTEGER NOT NULL DEFAULT 0,
      details TEXT, org_id TEXT
    )`);
    const table = sqliteTable("legacy_runs", {
      id: text("id").primaryKey(),
      ruleId: text("rule_id").notNull(),
      ruleName: text("rule_name").notNull(),
      triggerEvent: text("trigger_event").notNull(),
      resource: text("resource").notNull(),
      recordId: text("record_id"),
      status: text("status").notNull(),
      ts: integer("ts").notNull(),
      executed: integer("executed").notNull(),
      details: text("details"),
      orgId: text("org_id"),
    });
    const runStore = createDrizzleAutomationRunStore({
      db: harness!.db,
      table,
      columns: { timestamp: "ts", actionsExecuted: "executed", actionDetails: "details", tenantId: "orgId" },
    });
    await runStore.record(run as any);
    const logs = await runStore.list(tenantScope("tenant-a"));
    expect(logs[0]?.timestamp).toBe(TIMESTAMP);
    expect(logs[0]?.actionDetails).toEqual(run.actionDetails);
  });
});

describe("automation adapters — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert/select with native JSON and bigint epoch params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let inserted = false;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (sqlText.startsWith("insert")) inserted = true;
      if (method === "all" && !inserted) return { rows: [] };
      if (method === "all" && sqlText.includes("automation_runs")) {
        return { rows: [[
          "run-1", "auto-1", "Escalate urgent", "create", "tickets", "7",
          "success", TIMESTAMP, 1, run.actionDetails, "tenant-a",
        ]] };
      }
      if (method === "all") {
        return { rows: [[
          "auto-1", "Escalate urgent", null, 1, "tickets", "create",
          null, null, rule.conditions, 0, null, null, rule.actions, "tenant-a",
        ]] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const ruleStore = createDrizzleAutomationRuleStore({ db, table: mysqlRules() });
    await ruleStore.add(rule, tenantScope("tenant-a"));
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`automation_rules`");
    expect(insert.params).toContain(JSON.stringify(rule.actions));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(rule.actions)));
    const got = await ruleStore.get("auto-1", tenantScope("tenant-a"));
    expect(got?.actions).toEqual(rule.actions);
    expect(got?.matchAll).toBe(false);

    const runStore = createDrizzleAutomationRunStore({ db, table: mysqlRuns() });
    await runStore.record(run as any);
    const runInsert = seen.filter((s) => s.sql.startsWith("insert"))[1]!;
    expect(runInsert.params).toContain(TIMESTAMP);
    const logs = await runStore.list(tenantScope("tenant-a"));
    expect(logs[0]?.timestamp).toBe(TIMESTAMP);
  });
});
