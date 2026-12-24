import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tenantScope } from "@honocube/contracts";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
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
import { createDrizzleEmailTemplateStore } from "../src/drizzle.js";
import { declareEmailTemplateTable as sqliteTemplates } from "../src/schema/sqlite.js";
import { declareEmailTemplateTable as postgresTemplates } from "../src/schema/postgres.js";
import { declareEmailTemplateTable as mysqlTemplates } from "../src/schema/mysql.js";
import { createEmailPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for email.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 * `layout_id` is a documented external reference — no layouts table.
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("email", "sqlite", "declareEmailTemplateTable", sqliteTemplates()),
  deriveTableGist("email", "postgresql", "declareEmailTemplateTable", postgresTemplates()),
  deriveTableGist("email", "mysql", "declareEmailTemplateTable", mysqlTemplates()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("email table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_email-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("epoch-ms is bigint and JSON native on pg/mysql (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain('"created_at" bigint NULL');
    expect(gistSql("postgresql")).toContain('"translations" jsonb');
    expect(gistSql("postgresql")).toContain('"layout_id" text NULL');
    expect(gistSql("mysql")).toContain("`body_html` mediumtext NOT NULL");
    expect(gistSql("mysql")).toContain("`tokens` json");
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
  });

  it("adapter fails fast on missing columns; plugin store is explicit", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleEmailTemplateStore({ db: {}, table })).toThrow(
      /email template store: table is missing required column/
    );
    expect(() => createEmailPlugin({} as any)).toThrow(/store is required/);
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const template = {
  id: "welcome",
  name: "Welcome",
  category: "transactional" as const,
  subject: "Welcome {{name}}",
  bodyHtml: "<p>Hello {{name}}</p>",
  bodyText: "Hello {{name}}",
  locale: "en",
  translations: { bn: { subject: "স্বাগতম {{name}}" } },
  tokens: [{ token: "name", label: "Name", category: "user" }],
  senderEmail: "hello@example.com",
  // External reference: stored verbatim, never validated (no layouts table).
  layoutId: "brand-main",
  active: true,
  tenantId: "tenant-a",
  createdAt: 1766570400000,
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`email adapter — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL and round-trips tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const store = createDrizzleEmailTemplateStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresTemplates() : sqliteTemplates(),
      });
      await store.upsert(template, tenantScope("tenant-a"));
      const mine = await store.get("welcome", tenantScope("tenant-a"));
      expect(mine?.translations).toEqual(template.translations);
      expect(mine?.tokens).toEqual(template.tokens);
      expect(mine?.layoutId).toBe("brand-main");
      expect(mine?.active).toBe(true);
      expect(mine?.createdAt).toBe(template.createdAt);
      expect(mine?.updatedAt).toBeGreaterThan(0);
      expect(await store.get("welcome", tenantScope("tenant-b"))).toBeUndefined();
      expect(await store.list(tenantScope("tenant-a"), { category: "transactional", locale: "en" })).toHaveLength(1);
      // Upsert updates in place, preserving createdAt.
      await store.upsert({ ...template, subject: "Hi {{name}}" }, tenantScope("tenant-a"));
      const updated = await store.get("welcome", tenantScope("tenant-a"));
      expect(updated?.subject).toBe("Hi {{name}}");
      expect(updated?.createdAt).toBe(template.createdAt);
    });
  });
}

describe("email adapter — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_templates (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      category TEXT NOT NULL, subject TEXT NOT NULL, preview_text TEXT,
      html TEXT NOT NULL, body_text TEXT, locale TEXT, translations TEXT,
      tokens TEXT, sender_name TEXT, sender_email TEXT, reply_to TEXT,
      layout TEXT, is_active INTEGER NOT NULL DEFAULT 1, org_id TEXT,
      created_at INTEGER, updated_at INTEGER
    )`);
    const { integer } = await import("drizzle-orm/sqlite-core");
    const table = sqliteTable("legacy_templates", {
      id: text("id").primaryKey(),
      name: text("name").notNull(),
      description: text("description"),
      category: text("category").notNull(),
      subject: text("subject").notNull(),
      previewText: text("preview_text"),
      html: text("html").notNull(),
      bodyText: text("body_text"),
      locale: text("locale"),
      translations: text("translations"),
      tokens: text("tokens"),
      senderName: text("sender_name"),
      senderEmail: text("sender_email"),
      replyTo: text("reply_to"),
      layout: text("layout"),
      isActive: integer("is_active").notNull(),
      orgId: text("org_id"),
      createdAt: integer("created_at"),
      updatedAt: integer("updated_at"),
    });
    const store = createDrizzleEmailTemplateStore({
      db: harness!.db,
      table,
      columns: { bodyHtml: "html", layoutId: "layout", active: "isActive", tenantId: "orgId" },
    });
    await store.upsert(template, tenantScope("tenant-a"));
    const mine = await store.get("welcome", tenantScope("tenant-a"));
    expect(mine?.bodyHtml).toBe(template.bodyHtml);
    expect(mine?.layoutId).toBe("brand-main");
    // Plain-integer active column: boolean shaped to 0/1 and back.
    expect(mine?.active).toBe(true);
  });
});

describe("email adapter — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert/select with native JSON and bigint epoch params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let inserted = false;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (sqlText.startsWith("insert")) inserted = true;
      if (method === "all" && !inserted) return { rows: [] };
      if (method === "all") {
        return { rows: [[
          "welcome", "Welcome", null, "transactional", template.subject, null,
          template.bodyHtml, template.bodyText, "en", template.translations,
          template.tokens, null, "hello@example.com", null, "brand-main",
          1, "tenant-a", template.createdAt, template.createdAt,
        ]] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleEmailTemplateStore({ db, table: mysqlTemplates() });
    await store.upsert(template, tenantScope("tenant-a"));
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`email_templates`");
    expect(insert.params).toContain(JSON.stringify(template.translations));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(template.translations)));
    expect(insert.params).toContain(template.createdAt);
    const mine = await store.get("welcome", tenantScope("tenant-a"));
    expect(mine?.translations).toEqual(template.translations);
    expect(mine?.active).toBe(true);
  });
});
