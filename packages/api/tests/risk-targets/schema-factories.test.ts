import { describe, it, expect, vi } from "vitest";
import { PgDialect, getTableConfig as pgConfig } from "drizzle-orm/pg-core";
import { MySqlDialect, getTableConfig as mysqlConfig } from "drizzle-orm/mysql-core";
import { SQLiteSyncDialect, getTableConfig as sqliteConfig } from "drizzle-orm/sqlite-core";
import {
  declarePostgresWriteGuardTable, declarePostgresNamingCounterTable,
  seedPostgresNamingCounter,
} from "../../src/schema/postgres.js";
import {
  declareMysqlWriteGuardTable, declareMysqlNamingCounterTable,
  seedMysqlNamingCounter,
} from "../../src/schema/mysql.js";
import {
  declareSqliteWriteGuardTable, declareSqliteNamingCounterTable,
  seedSqliteNamingCounter,
} from "../../src/schema/sqlite.js";

/**
 * Risk-target coverage: the opt-in atomicity tables (write guard +
 * naming counter) in every dialect. The guard CHECK (ok = 1) is what
 * aborts a CAS-mismatched batch; the counter PK (tenant_id, series)
 * is what makes allocation atomic. A factory that silently dropped
 * either would break atomicity without any runtime error, so the
 * declared shape is asserted, not snapshotted.
 */
const colSummary = (config: any) =>
  config.columns.map((c: any) => ({
    name: c.name, notNull: c.notNull, primary: c.primary,
    hasDefault: c.hasDefault,
  }));

describe("write-guard factories", () => {
  it("postgres: id PK + ok NOT NULL + CHECK ok = 1", () => {
    const cfg = pgConfig(declarePostgresWriteGuardTable());
    expect(cfg.name).toBe("honocube_write_guard");
    expect(colSummary(cfg)).toEqual([
      { name: "id", notNull: true, primary: true, hasDefault: false },
      { name: "ok", notNull: true, primary: false, hasDefault: false },
    ]);
    expect(cfg.checks).toHaveLength(1);
    expect(cfg.checks[0]!.name).toBe("honocube_write_guard_ok");
    expect(new PgDialect().sqlToQuery(cfg.checks[0]!.value).sql).toContain('"ok" = 1');
  });

  it("mysql: varchar id PK + ok NOT NULL + CHECK ok = 1", () => {
    const cfg = mysqlConfig(declareMysqlWriteGuardTable());
    expect(cfg.name).toBe("honocube_write_guard");
    expect(colSummary(cfg)).toEqual([
      { name: "id", notNull: true, primary: true, hasDefault: false },
      { name: "ok", notNull: true, primary: false, hasDefault: false },
    ]);
    expect(cfg.columns[0]!.length).toBe(191);
    expect(cfg.checks).toHaveLength(1);
    expect(new MySqlDialect().sqlToQuery(cfg.checks[0]!.value).sql).toContain("`ok` = 1");
  });

  it("sqlite: id PK + ok NOT NULL + CHECK ok = 1", () => {
    const cfg = sqliteConfig(declareSqliteWriteGuardTable());
    expect(cfg.name).toBe("honocube_write_guard");
    expect(colSummary(cfg)).toEqual([
      { name: "id", notNull: true, primary: true, hasDefault: false },
      { name: "ok", notNull: true, primary: false, hasDefault: false },
    ]);
    expect(cfg.checks).toHaveLength(1);
    expect(new SQLiteSyncDialect().sqlToQuery(cfg.checks[0]!.value).sql).toContain('"ok" = 1');
  });

  it("custom table names are honoured in every dialect", () => {
    expect(pgConfig(declarePostgresWriteGuardTable("my_guard")).name).toBe("my_guard");
    expect(mysqlConfig(declareMysqlWriteGuardTable("my_guard")).name).toBe("my_guard");
    expect(sqliteConfig(declareSqliteWriteGuardTable("my_guard")).name).toBe("my_guard");
  });
});

describe("naming-counter factories", () => {
  const expectCounter = (cfg: any) => {
    expect(cfg.name).toBe("honocube_naming_counter");
    expect(colSummary(cfg)).toEqual([
      { name: "tenant_id", notNull: true, primary: false, hasDefault: true },
      { name: "series", notNull: true, primary: false, hasDefault: false },
      { name: "value", notNull: true, primary: false, hasDefault: true },
    ]);
    // Composite PK (tenant_id, series): the atomic upsert key.
    expect(cfg.primaryKeys).toHaveLength(1);
    expect(cfg.primaryKeys[0]!.columns.map((c: any) => c.name)).toEqual(["tenant_id", "series"]);
  };

  it("postgres counter shape", () => {
    expectCounter(pgConfig(declarePostgresNamingCounterTable()));
    expect(pgConfig(declarePostgresNamingCounterTable("counters")).name).toBe("counters");
  });

  it("mysql counter shape (varchar keys sized for the PK index)", () => {
    const cfg = mysqlConfig(declareMysqlNamingCounterTable());
    expectCounter(cfg);
    expect(cfg.columns[0]!.length).toBe(191);
    expect(cfg.columns[1]!.length).toBe(191);
    expect(mysqlConfig(declareMysqlNamingCounterTable("counters")).name).toBe("counters");
  });

  it("sqlite counter shape", () => {
    expectCounter(sqliteConfig(declareSqliteNamingCounterTable()));
    expect(sqliteConfig(declareSqliteNamingCounterTable("counters")).name).toBe("counters");
  });
});

/**
 * Seed helpers: INSERT, and on a unique conflict (however deeply the
 * driver wraps it) an UPDATE that only ever RAISES the floor —
 * re-running a seed must never lower the counter and reuse numbers.
 * Values are bound parameters, never interpolated.
 */
const seedCases = [
  {
    name: "postgres", seed: seedPostgresNamingCounter,
    render: (q: any) => new PgDialect().sqlToQuery(q),
    tableSql: '"honocube_naming_counter"',
  },
  {
    name: "mysql", seed: seedMysqlNamingCounter,
    render: (q: any) => new MySqlDialect().sqlToQuery(q),
    tableSql: "`honocube_naming_counter`",
  },
  {
    name: "sqlite", seed: seedSqliteNamingCounter,
    render: (q: any) => new SQLiteSyncDialect().sqlToQuery(q),
    tableSql: '"honocube_naming_counter"',
  },
] as const;

describe.each(seedCases)("seed $name naming counter", ({ seed, render, tableSql }) => {
  it("inserts with bound values and the default tenant", async () => {
    const calls: any[] = [];
    const executor = { queryRaw: vi.fn(async (q: any) => { calls.push(q); return []; }) };
    await seed(executor, { series: "INV-", value: 41 });
    expect(calls).toHaveLength(1);
    const { sql, params } = render(calls[0]);
    expect(sql).toContain(`insert into ${tableSql} (tenant_id, series, value)`);
    expect(params).toEqual(["", "INV-", 41]);
    expect(sql).not.toContain("INV-");
  });

  it("conflict (wrapped in a cause chain) raises the floor, never lowers it", async () => {
    const calls: any[] = [];
    const executor = {
      execute: vi.fn(async (q: any) => {
        calls.push(q);
        if (calls.length === 1) {
          const inner = new Error("duplicate key value violates unique constraint");
          throw new Error("Failed query", { cause: inner });
        }
        return [];
      }),
    };
    await seed(executor, { tenantId: "t1", series: "INV-", value: 100 });
    expect(calls).toHaveLength(2);
    const update = render(calls[1]);
    expect(update.sql).toContain("update");
    expect(update.sql).toContain("case when value <");
    expect(update.sql).toContain("else value end");
    expect(update.params).toEqual([100, 100, "t1", "INV-"]);
  });

  it("non-conflict errors rethrow without an update attempt", async () => {
    const executor = {
      run: vi.fn(async () => { throw new Error("connection refused"); }),
    };
    await expect(seed(executor, { series: "INV-", value: 1 }))
      .rejects.toThrow("connection refused");
    expect(executor.run).toHaveBeenCalledTimes(1);
  });

  it("rejects non-identifier table names before touching the executor", async () => {
    const executor = { queryRaw: vi.fn(async () => []) };
    await expect(seed(executor, { series: "INV-", value: 1, table: "x; drop table y" }))
      .rejects.toThrow(/Invalid table name/);
    await expect(seed(executor, { series: "INV-", value: 1, table: "9bad" }))
      .rejects.toThrow(/Invalid table name/);
    expect(executor.queryRaw).not.toHaveBeenCalled();
  });

  it("custom table name is used as an identifier", async () => {
    const calls: any[] = [];
    await seed({ all: async (q: any) => { calls.push(q); } },
      { series: "S", value: 2, table: "my_counters" });
    expect(render(calls[0]).sql).toContain("my_counters");
  });

  it("executor without a callable seam fails loudly", async () => {
    await expect(seed({}, { series: "INV-", value: 1 }))
      .rejects.toThrow(/Seed executor must be/);
    await expect(seed(undefined, { series: "INV-", value: 1 }))
      .rejects.toThrow(/Seed executor must be/);
  });

  it("queryRaw wins over execute/run/all and keeps its this-binding", async () => {
    const executor = {
      marker: "bound",
      queryRaw: vi.fn(async function (this: any) { return this.marker; }),
      execute: vi.fn(async () => { throw new Error("wrong seam"); }),
      run: vi.fn(async () => { throw new Error("wrong seam"); }),
      all: vi.fn(async () => { throw new Error("wrong seam"); }),
    };
    await seed(executor, { series: "INV-", value: 1 });
    expect(executor.queryRaw).toHaveBeenCalledTimes(1);
    expect(executor.execute).not.toHaveBeenCalled();
  });
});
