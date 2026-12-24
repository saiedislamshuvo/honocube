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
