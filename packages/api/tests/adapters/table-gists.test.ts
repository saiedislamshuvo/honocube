import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  kernelTableGists,
  renderTableGistsMarkdown,
  deriveTableGist,
} from "../../src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
} from "../fixtures/dialect-harness.js";

/**
 * Gist anti-rot (table-ports Phase 0): gists are derived from the
 * factories, the generated SQL is executed per dialect, and the docs
 * partial must match the derivation byte for byte.
 *
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional drivers; skipped by name when not
 * installed), mysql SIMULATED/SQL-generation only (no live MySQL in
 * this environment — assertions on rendered SQL shape).
 */
const gists = kernelTableGists();
const here = dirname(fileURLToPath(import.meta.url));

describe("kernel table gists", () => {
  it("covers every kernel table with a factory-derived gist", () => {
    const keys = gists.map((g) => `${g.feature}:${g.dialect}`).sort();
    expect(keys).toContain("idempotency:sqlite");
    expect(keys).toContain("naming-counter:postgresql");
    expect(keys).toContain("naming-counter:mysql");
    expect(keys).toContain("write-guard:postgresql");
    expect(keys).toContain("write-guard:mysql");
    for (const gist of gists) {
      expect(gist.sql).toContain(`CREATE TABLE`);
      expect(gist.typescript).toContain(gist.tableName);
    }
  });

  it("docs partial matches the derivation byte for byte", () => {
    const partial = readFileSync(
      resolve(here, "../../../../apps/docs/docs/guides/_kernel-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("derives jsonb/timestamptz/boolean/unique shapes faithfully (Phase 2 plugins)", async () => {
    const { pgTable, text, jsonb, timestamp, boolean, uniqueIndex } =
      await import("drizzle-orm/pg-core");
    const pg = deriveTableGist(
      "probe",
      "postgresql",
      "declareProbeTable",
      pgTable(
        "probe",
        {
          id: text("id").primaryKey(),
          payload: jsonb("payload"),
          enabled: boolean("enabled").notNull().default(true),
          createdAt: timestamp("created_at", {
            withTimezone: true,
            mode: "string",
          }).notNull(),
          tenantId: text("tenant_id").notNull().default(""),
        },
        (t) => [uniqueIndex("probe_tenant_idx").on(t.tenantId, t.id)]
      )
    );
    expect(pg.sql).toContain('"payload" jsonb');
    expect(pg.sql).toContain('"created_at" timestamptz NOT NULL');
    expect(pg.sql).toContain(
      'CREATE UNIQUE INDEX "probe_tenant_idx" ON "probe" ("tenant_id", "id");'
    );
    expect(pg.typescript).toContain(
      'timestamp("created_at", { withTimezone: true, mode: "string" })'
    );
    expect(pg.typescript).toContain("uniqueIndex(");

    const { sqliteTable, text: liteText, integer } = await import(
      "drizzle-orm/sqlite-core"
    );
    const lite = deriveTableGist(
      "probe",
      "sqlite",
      "declareProbeTable",
      sqliteTable("probe", {
        id: liteText("id").primaryKey(),
        enabled: integer("enabled", { mode: "boolean" })
          .notNull()
          .default(true),
      })
    );
    expect(lite.sql).toContain('"enabled" integer NOT NULL DEFAULT true');
    expect(lite.typescript).toContain('integer("enabled", { mode: "boolean" })');

    const {
      mysqlTable, varchar, boolean: myBoolean, timestamp: myTs, datetime: myDt,
    } = await import("drizzle-orm/mysql-core");
    const my = deriveTableGist(
      "probe",
      "mysql",
      "declareProbeTable",
      mysqlTable("probe", {
        id: varchar("id", { length: 64 }).primaryKey(),
        enabled: myBoolean("enabled").notNull().default(true),
        createdAt: myTs("created_at").notNull(),
        updatedAt: myDt("updated_at", { fsp: 3 }).notNull(),
        retryAt: myDt("retry_at", { mode: "string", fsp: 3 }),
      })
    );
    // MySQL simulated/SQL-generation tier: shape assertions only.
    expect(my.sql).toContain("`id` varchar(64) PRIMARY KEY");
    expect(my.sql).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(my.sql).toContain("`created_at` timestamp NOT NULL");
    // fsp is rendered in both SQL and TS gists (datetime(3) instants).
    expect(my.sql).toContain("`updated_at` datetime(3) NOT NULL");
    expect(my.sql).toContain("`retry_at` datetime(3) NULL");
    expect(my.typescript).toContain('datetime("updated_at", { fsp: 3 })');
    expect(my.typescript).toContain(
      'datetime("retry_at", { mode: "string", fsp: 3 })'
    );
  });

  it("fails loudly on a column type it cannot render faithfully", async () => {
    const { pgTable, serial } = await import("drizzle-orm/pg-core");
    const table = pgTable("probe", { id: serial("id").primaryKey() });
    expect(() =>
      deriveTableGist("probe", "postgresql", "declareProbeTable", table)
    ).toThrow(/unsupported column type/);
    // The historical shipped-SQL traps cannot be produced.
    for (const gist of gists.filter((g) => g.dialect === "mysql")) {
      expect(gist.sql).not.toMatch(/text\s+PRIMARY KEY/i);
    }
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`gist SQL execution — ${dialectLabel(dialect)}`, () => {
    it("executes every kernel gist and enforces its constraints", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        // Optional driver not installed in this environment; skip by
        // name rather than silently passing.
        ctx.skip(
          `${dialectLabel(dialect)} driver not installed (scratch-only dependency)`
        );
        return;
      }
      harnesses.push(harness);
      for (const gist of gists.filter((g) => g.dialect === gistDialect)) {
        await harness.execSql(gist.sql);
      }
      // Write-guard CHECK (ok = 1) must actually bite.
      await expect(
        harness.execSql(
          `INSERT INTO honocube_write_guard (id, ok) VALUES ('probe', 0)`
        )
      ).rejects.toThrow();
      await harness.execSql(
        `INSERT INTO honocube_write_guard (id, ok) VALUES ('probe', 1)`
      );
      // Naming counter composite PK must actually bite.
      await harness.execSql(
        `INSERT INTO honocube_naming_counter (tenant_id, series, value) VALUES ('t1', 'INV-', 1)`
      );
      await expect(
        harness.execSql(
          `INSERT INTO honocube_naming_counter (tenant_id, series, value) VALUES ('t1', 'INV-', 2)`
        )
      ).rejects.toThrow();
    });
  });
}

describe("gist SQL generation — mysql (SIMULATED, SQL-generation only)", () => {
  it("renders MySQL-valid shapes (varchar PKs, bigint counters)", () => {
    const mysqlGists = gists.filter((g) => g.dialect === "mysql");
    expect(mysqlGists.length).toBeGreaterThan(0);
    for (const gist of mysqlGists) {
      expect(gist.sql).toContain("`");
      expect(gist.sql).not.toMatch(/\btext\s+PRIMARY KEY/i);
    }
    const counter = mysqlGists.find((g) => g.feature === "naming-counter")!;
    expect(counter.sql).toContain("`tenant_id` varchar(191) NOT NULL DEFAULT ''");
    expect(counter.sql).toContain("`value` bigint NOT NULL DEFAULT 0");
    expect(counter.sql).toContain("PRIMARY KEY (`tenant_id`, `series`)");
    const guard = mysqlGists.find((g) => g.feature === "write-guard")!;
    expect(guard.sql).toContain("`id` varchar(191) PRIMARY KEY");
    expect(guard.sql).toContain("CONSTRAINT `honocube_write_guard_ok` CHECK (`ok` = 1)");
  });
});

describe("gist derivation — numeric/decimal + partial indexes (Phase 3)", () => {
  it("derives pg numeric + partial unique index, executes it live", { timeout: 60_000 }, async (ctx) => {
    const { pgTable, text, numeric, boolean, uniqueIndex } =
      await import("drizzle-orm/pg-core");
    const { sql } = await import("drizzle-orm");
    const table = pgTable("probe_rates", {
      code: text("code").primaryKey(),
      rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
      isBase: boolean("is_base"),
    }, (t) => [
      uniqueIndex("probe_rates_base_unique").on(t.isBase).where(sql`${t.isBase} = true`),
    ]);
    const gist = deriveTableGist("probe", "postgresql", "declareProbeTable", table);
    expect(gist.sql).toContain('"rate" numeric(20, 10) NOT NULL');
    expect(gist.sql).toContain(
      'CREATE UNIQUE INDEX "probe_rates_base_unique" ON "probe_rates" ("is_base") WHERE "is_base" = true;'
    );
    expect(gist.typescript).toContain('numeric("rate", { precision: 20, scale: 10 })');
    expect(gist.typescript).toContain(".where(sql`${t.isBase} = true`)");
    const harness = await setupDialect("postgresql");
    if (!harness) {
      ctx.skip("postgresql via pglite (live) driver not installed (scratch-only dependency)");
      return;
    }
    harnesses.push(harness);
    await harness.execSql(gist.sql);
    await harness.execSql(`INSERT INTO probe_rates VALUES ('USD', '1', true), ('EUR', '0.9', false), ('GBP', '0.8', false)`);
    await expect(
      harness.execSql(`INSERT INTO probe_rates VALUES ('JPY', '150', true)`)
    ).rejects.toThrow();
  });

  it("derives mysql decimal + sqlite partial unique index shapes", async () => {
    const { mysqlTable, varchar, decimal } = await import("drizzle-orm/mysql-core");
    const mysql = deriveTableGist("probe", "mysql", "declareProbeTable",
      mysqlTable("probe_rates", {
        code: varchar("code", { length: 16 }).primaryKey(),
        rate: decimal("rate", { precision: 20, scale: 10 }).notNull(),
      }));
    expect(mysql.sql).toContain("`rate` decimal(20, 10) NOT NULL");
    expect(mysql.typescript).toContain('decimal("rate", { precision: 20, scale: 10 })');

    const { sqliteTable, text, integer, uniqueIndex } =
      await import("drizzle-orm/sqlite-core");
    const { sql } = await import("drizzle-orm");
    const lite = deriveTableGist("probe", "sqlite", "declareProbeTable",
      sqliteTable("probe_rates", {
        code: text("code").primaryKey(),
        isBase: integer("is_base", { mode: "boolean" }),
      }, (t) => [
        uniqueIndex("probe_rates_base_unique").on(t.isBase).where(sql`${t.isBase} = 1`),
      ]));
    expect(lite.sql).toContain(
      'CREATE UNIQUE INDEX "probe_rates_base_unique" ON "probe_rates" ("is_base") WHERE "is_base" = 1;'
    );
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(lite.sql);
    await harness!.execSql(`INSERT INTO probe_rates VALUES ('USD', 1), ('EUR', 0), ('GBP', 0)`);
    await expect(
      harness!.execSql(`INSERT INTO probe_rates VALUES ('JPY', 1)`)
    ).rejects.toThrow();
  });
});
