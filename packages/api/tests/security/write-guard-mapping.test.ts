import { describe, it, expect } from "vitest";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { deriveTableGist } from "../../src/schema/gists.js";
import {
  declareSqliteWriteGuardTable,
} from "../../src/schema/sqlite.js";
import { declarePostgresWriteGuardTable } from "../../src/schema/postgres.js";
import { declareMysqlWriteGuardTable } from "../../src/schema/mysql.js";
import {
  resolveWriteGuardShape,
  writeGuardConstraintName,
} from "../../src/schema/write-guard.js";
import { createDrizzleAdapter } from "../../src/adapters/drizzle.js";
import { setupDialect } from "../fixtures/dialect-harness.js";

/**
 * Write-guard mapping + constraint naming (table-ports Phase 1):
 * renamed guard tables/columns work via mapping, and the CHECK
 * constraint name derives from the table name so two guard tables
 * cannot collide on a hardcoded name.
 */
describe("write guard constraint naming", () => {
  it("derives the constraint name from the table name", () => {
    expect(writeGuardConstraintName("honocube_write_guard")).toBe(
      "honocube_write_guard_ok"
    );
    const renamed = deriveTableGist(
      "write-guard", "sqlite", "declareSqliteWriteGuardTable",
      declareSqliteWriteGuardTable("my_guard")
    );
    expect(renamed.sql).toContain('CONSTRAINT "my_guard_ok" CHECK ("ok" = 1)');
    const pg = deriveTableGist(
      "write-guard", "postgresql", "declarePostgresWriteGuardTable",
      declarePostgresWriteGuardTable("my_guard")
    );
    expect(pg.sql).toContain('CONSTRAINT "my_guard_ok"');
    const my = deriveTableGist(
      "write-guard", "mysql", "declareMysqlWriteGuardTable",
      declareMysqlWriteGuardTable("my_guard")
    );
    expect(my.sql).toContain("CONSTRAINT `my_guard_ok`");
    // Default name keeps the historical constraint name.
    const dflt = deriveTableGist(
      "write-guard", "sqlite", "declareSqliteWriteGuardTable",
      declareSqliteWriteGuardTable()
    );
    expect(dflt.sql).toContain('"honocube_write_guard_ok"');
  });

  it("rejects non-identifier guard table names in factories", () => {
    expect(() => declareSqliteWriteGuardTable("bad-name")).toThrow(
      /Invalid table name/
    );
    expect(() => declarePostgresWriteGuardTable("bad name")).toThrow(
      /Invalid table name/
    );
    expect(() => declareMysqlWriteGuardTable("bad;name")).toThrow(
      /Invalid table name/
    );
  });
});

describe("write guard column mapping", () => {
  const myGuard = sqliteTable("my_guard", {
    guardKey: text("guard_key").primaryKey(),
    passed: integer("passed").notNull(),
  });

  it("resolves renamed columns from the table object + mapping", () => {
    const shape = resolveWriteGuardShape("sqlite", {
      table: myGuard as any,
      columns: { id: "guardKey", ok: "passed" },
    });
    expect(shape).toEqual({
      tableName: "my_guard",
      idColumn: "guard_key",
      okColumn: "passed",
    });
    expect(() =>
      resolveWriteGuardShape("sqlite", { table: myGuard as any })
    ).toThrow(/missing required column/);
  });

  it("guard statements target the mapped table/columns and enforce CHECK live", async () => {
    const harness = await setupDialect("sqlite");
    try {
      await harness!.execSql(
        `CREATE TABLE items (id INTEGER PRIMARY KEY, version INTEGER);
         INSERT INTO items VALUES (1, 3);
         CREATE TABLE my_guard (
           guard_key TEXT PRIMARY KEY,
           passed INTEGER NOT NULL,
           CONSTRAINT my_guard_ok CHECK (passed = 1))`
      );
      const items = sqliteTable("items", {
        id: integer("id").primaryKey(),
        version: integer("version"),
      });
      const adapter: any = createDrizzleAdapter(harness!.db, {
        dialect: "sqlite",
      });
      const shape = resolveWriteGuardShape("sqlite", {
        table: myGuard as any,
        columns: { id: "guardKey", ok: "passed" },
      });
      const { eq } = await import("drizzle-orm");
      const passing = adapter.guardStatement(shape, "tok-pass", [
        { table: items, id: 1, predicate: eq(items.version, 3) },
      ]);
      const built = passing.getQuery();
      expect(built.sql).toContain(
        'insert into "my_guard" ("guard_key", "passed")'
      );
      await harness!.client.execute({ sql: built.sql, args: built.params });
      const cleanup = adapter.guardCleanupStatement(shape, "tok-pass").getQuery();
      expect(cleanup.sql).toContain('delete from "my_guard" where "guard_key" = ?');
      await harness!.client.execute({ sql: cleanup.sql, args: cleanup.params });

      const failing = adapter.guardStatement(shape, "tok-fail", [
        { table: items, id: 1, predicate: eq(items.version, 99) },
      ]);
      const failingBuilt = failing.getQuery();
      await expect(
        harness!.client.execute({ sql: failingBuilt.sql, args: failingBuilt.params })
      ).rejects.toThrow();
    } finally {
      await harness!.cleanup();
    }
  });
});
