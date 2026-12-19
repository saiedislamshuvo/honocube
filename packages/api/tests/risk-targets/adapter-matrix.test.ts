import { describe, it, expect, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createDrizzleAdapter } from "../../src/adapters/drizzle.js";
import {
  isWritePacket, normalizeWriteResult, assumedCapabilities,
} from "../../src/adapters/base.js";

/**
 * Risk-target coverage: driver detection / capabilities matrix and
 * queryRaw result-shape normalization. Capabilities decide whether
 * the kernel may use interactive transactions, batch CAS guards and
 * multi-row chunk sizes — a wrong guess silently breaks atomicity,
 * so every known driver and the unknown-driver fallback are pinned.
 */
const items = sqliteTable("items", {
  id: integer("id").primaryKey(), title: text("title"),
});
const noId = sqliteTable("no_id", { title: text("title") });

const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});

describe("driver detection and capabilities", () => {
  const cases: Array<[string, string, object]> = [
    // driver, dialect, expected capability subset
    ["d1", "sqlite", { batch: false, interactiveTransaction: false, asyncInteractiveTransaction: false, returning: true, maxParams: 100 }],
    ["sqlite-proxy", "sqlite", { interactiveTransaction: false, asyncInteractiveTransaction: false, maxParams: 32766 }],
    ["neon-http", "postgresql", { interactiveTransaction: false, asyncInteractiveTransaction: false, maxParams: 65535 }],
    ["better-sqlite3", "sqlite", { interactiveTransaction: true, asyncInteractiveTransaction: false, maxParams: 32766 }],
    ["bun-sqlite", "sqlite", { interactiveTransaction: true, asyncInteractiveTransaction: false }],
    ["sql-js", "sqlite", { interactiveTransaction: true, asyncInteractiveTransaction: false }],
    ["libsql", "sqlite", { interactiveTransaction: true, asyncInteractiveTransaction: true, maxParams: 32766 }],
    ["postgres-js", "postgresql", { interactiveTransaction: true, asyncInteractiveTransaction: true, returning: true, maxParams: 65535 }],
    ["node-postgres", "postgresql", { asyncInteractiveTransaction: true }],
    ["vercel-postgres", "postgresql", { asyncInteractiveTransaction: true }],
    ["neon-serverless", "postgresql", { asyncInteractiveTransaction: true }],
    ["pglite", "postgresql", { asyncInteractiveTransaction: true }],
    ["mysql2", "mysql", { interactiveTransaction: true, asyncInteractiveTransaction: true, returning: false, maxParams: 65535 }],
    ["planetscale-serverless", "mysql", { asyncInteractiveTransaction: true, returning: false }],
  ];

  it.each(cases)("declared driver %s (%s)", (driver, dialect, expected) => {
    const adapter = createDrizzleAdapter({}, { dialect: dialect as any, driver });
    expect(adapter.capabilities()).toMatchObject({ dialect, driver, ...expected });
  });

  it("batch capability reflects the db object's batch method", () => {
    expect(createDrizzleAdapter({ batch: async () => [] }, { dialect: "sqlite", driver: "d1" })
      .capabilities().batch).toBe(true);
    expect(createDrizzleAdapter({}, { dialect: "sqlite", driver: "d1" })
      .capabilities().batch).toBe(false);
  });

  it("constructor-name detection identifies drivers when none is declared", () => {
    class LibSQLSession {}
    class D1Session {}
    class BetterSQLite3Session {}
    class NeonHttpSession {}
    class MySql2Session {}
    const detect = (session: any, dialect: string) =>
      createDrizzleAdapter({ session }, { dialect: dialect as any }).capabilities().driver;
    expect(detect(new LibSQLSession(), "sqlite")).toBe("libsql");
    expect(detect(new D1Session(), "sqlite")).toBe("d1");
    expect(detect(new BetterSQLite3Session(), "sqlite")).toBe("better-sqlite3");
    expect(detect(new NeonHttpSession(), "postgresql")).toBe("neon-http");
    expect(detect(new MySql2Session(), "mysql")).toBe("mysql2");
  });

  it("unknown driver: conservative capabilities + loud warning, never assumed interactive", () => {
    const warn = quiet();
    const adapter = createDrizzleAdapter({}, { dialect: "postgresql", driver: "mystery-driver" });
    expect(adapter.capabilities()).toMatchObject({
      driver: "mystery-driver",
      interactiveTransaction: false,
      asyncInteractiveTransaction: false,
      maxParams: 100,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not identify"));
    // Warn-once per dialect:driver.
    warn.mockClear();
    createDrizzleAdapter({}, { dialect: "postgresql", driver: "mystery-driver" });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("no driver and unrecognizable db is unknown, not a dialect guess", () => {
    const warn = quiet();
    const caps = createDrizzleAdapter({}, { dialect: "mysql" }).capabilities();
    expect(caps.driver).toBe("unknown");
    expect(caps.interactiveTransaction).toBe(false);
    expect(caps.maxParams).toBe(100);
    warn.mockRestore();
  });

  it("dialect mismatch between config and driver is a startup error", () => {
    class PgDialect {}
    expect(() => createDrizzleAdapter(
      { dialect: new PgDialect() }, { dialect: "sqlite", driver: "libsql" }))
      .toThrow(/dialect mismatch/);
    class MySqlDialect {}
    expect(() => createDrizzleAdapter(
      { dialect: new MySqlDialect() }, { dialect: "postgresql", driver: "postgres-js" }))
      .toThrow(/dialect mismatch/);
    class SQLiteDialect {}
    expect(createDrizzleAdapter(
      { dialect: new SQLiteDialect() }, { dialect: "sqlite", driver: "libsql" })
      .getDialect()).toBe("sqlite");
  });
});

describe("queryRaw result-shape matrix", () => {
  const adapterWith = (db: any, dialect = "sqlite", driver = "libsql") =>
    createDrizzleAdapter(db, { dialect: dialect as any, driver });

  it("plain rows array passes through (all seam preferred)", async () => {
    const adapter = adapterWith({
      all: async () => [{ id: 1 }],
      execute: async () => { throw new Error("wrong seam"); },
      run: async () => { throw new Error("wrong seam"); },
    });
    await expect(adapter.queryRaw("q")).resolves.toEqual([{ id: 1 }]);
  });

  it("mysql [rows, fields] tuple unwraps to rows", async () => {
    const adapter = adapterWith(
      { execute: async () => [[{ id: 1 }], [{ name: "id" }]] }, "mysql", "mysql2");
    await expect(adapter.queryRaw("q")).resolves.toEqual([{ id: 1 }]);
    // A two-row result is not mistaken for a tuple.
    const two = adapterWith(
      { execute: async () => [{ id: 1 }, { id: 2 }] }, "mysql", "mysql2");
    await expect(two.queryRaw("q")).resolves.toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("{rows} (pg) and {results} (D1) envelopes unwrap", async () => {
    await expect(adapterWith({ execute: async () => ({ rows: [{ id: 1 }] }) }, "postgresql", "postgres-js")
      .queryRaw("q")).resolves.toEqual([{ id: 1 }]);
    await expect(adapterWith({ run: async () => ({ results: [{ id: 2 }] }) }, "sqlite", "d1")
      .queryRaw("q")).resolves.toEqual([{ id: 2 }]);
  });

  it("packet objects wrap, null becomes empty", async () => {
    await expect(adapterWith({ run: async () => ({ insertId: 9, affectedRows: 1 }) }, "mysql", "mysql2")
      .queryRaw("q")).resolves.toEqual([{ insertId: 9, affectedRows: 1 }]);
    await expect(adapterWith({ run: async () => null }).queryRaw("q")).resolves.toEqual([]);
    await expect(adapterWith({ run: async () => undefined }).queryRaw("q")).resolves.toEqual([]);
  });

  it("sqlite prefers run over execute; no seam is a loud error", async () => {
    const calls: string[] = [];
    const adapter = adapterWith({
      run: async () => { calls.push("run"); return []; },
      execute: async () => { calls.push("execute"); return []; },
    });
    await adapter.queryRaw("q");
    expect(calls).toEqual(["run"]);
    // execute-only sqlite still works (last-resort seam).
    await expect(adapterWith({ execute: async () => [{ id: 1 }] }).queryRaw("q"))
      .resolves.toEqual([{ id: 1 }]);
    await expect(adapterWith({}).queryRaw("q"))
      .rejects.toThrow(/does not support raw queries/);
  });
});

describe("execute / rawStatement seams", () => {
  it("execute prefers run, then execute, else loud", async () => {
    const a = createDrizzleAdapter(
      { run: async () => "ran", execute: async () => "executed" },
      { dialect: "sqlite", driver: "libsql" });
    await expect(a.execute("q")).resolves.toBe("ran");
    const b = createDrizzleAdapter(
      { execute: async () => "executed" }, { dialect: "postgresql", driver: "postgres-js" });
    await expect(b.execute("q")).resolves.toBe("executed");
    const c = createDrizzleAdapter({}, { dialect: "sqlite", driver: "libsql" });
    await expect(c.execute("q")).rejects.toThrow(/does not support execute or run/);
  });

  it("guard statements validate the guard table identifier", () => {
    const adapter = createDrizzleAdapter(
      { run: (q: any) => q }, { dialect: "sqlite", driver: "d1" });
    expect(() => adapter.guardStatement!("bad;name", "tok", []))
      .toThrow(/Invalid table name/);
    expect(() => adapter.guardCleanupStatement!("bad name", "tok"))
      .toThrow(/Invalid table name/);
    expect(adapter.guardStatement!("honocube_write_guard", "tok", [])).toBeTruthy();
    expect(adapter.guardCleanupStatement!("honocube_write_guard", "tok")).toBeTruthy();
  });

  it("guard with checks composes exists() predicates; table without id refuses", () => {
    const adapter = createDrizzleAdapter(
      { run: (q: any) => q }, { dialect: "sqlite", driver: "d1" });
    const stmt = adapter.guardStatement!("honocube_write_guard", "tok", [
      { table: items, id: 1 },
      { table: items, id: 2, predicate: undefined },
    ]);
    expect(stmt).toBeTruthy();
    expect(() => adapter.guardStatement!("honocube_write_guard", "tok", [
      { table: noId, id: 1 },
    ])).toThrow(/must have an 'id' column/);
    expect(() => adapter.updateStmt(noId, 1, { title: "x" }))
      .toThrow(/must have an 'id' column/);
    expect(() => adapter.deleteStmt(noId, 1)).toThrow(/must have an 'id' column/);
  });

  it("raw statement with no run/execute/all seam is loud", () => {
    const adapter = createDrizzleAdapter({}, { dialect: "sqlite", driver: "libsql" });
    expect(() => adapter.guardCleanupStatement!("honocube_write_guard", "tok"))
      .toThrow(/does not support raw statements/);
    const viaAll = createDrizzleAdapter(
      { all: (q: any) => q }, { dialect: "sqlite", driver: "better-sqlite3" });
    expect(viaAll.guardCleanupStatement!("honocube_write_guard", "tok")).toBeTruthy();
    const viaExecute = createDrizzleAdapter(
      { execute: (q: any) => q }, { dialect: "postgresql", driver: "postgres-js" });
    expect(viaExecute.guardCleanupStatement!("honocube_write_guard", "tok")).toBeTruthy();
  });
});

describe("transaction routing", () => {
  it("batch-only and unknown drivers refuse interactive transactions with a code", async () => {
    for (const [driver, dialect] of [["d1", "sqlite"], ["neon-http", "postgresql"], ["sqlite-proxy", "sqlite"]] as const) {
      const adapter = createDrizzleAdapter({}, { dialect, driver });
      await expect(adapter.transaction(async () => 1))
        .rejects.toMatchObject({ code: "INTERACTIVE_TRANSACTION_UNSUPPORTED" });
    }
    const warn = quiet();
    const unknown = createDrizzleAdapter({}, { dialect: "sqlite", driver: "mystery-2" });
    await expect(unknown.transaction(async () => 1))
      .rejects.toThrow(/pass an explicit driver/);
    warn.mockRestore();
  });

  it("sync driver: BEGIN/COMMIT around the callback, ROLLBACK on throw", async () => {
    const statements: string[] = [];
    const db = {
      run: async (q: any) => { statements.push(JSON.stringify(q)); return []; },
    };
    const adapter = createDrizzleAdapter(db, { dialect: "sqlite", driver: "better-sqlite3" });
    await expect(adapter.transaction(async () => "done")).resolves.toBe("done");
    expect(statements.join(" ")).toContain("BEGIN");
    expect(statements.join(" ")).toContain("COMMIT");
    statements.length = 0;
    await expect(adapter.transaction(async () => { throw new Error("nope"); }))
      .rejects.toThrow("nope");
    expect(statements.join(" ")).toContain("ROLLBACK");
    expect(statements.join(" ")).not.toContain("COMMIT");
  });

  it("sync driver: nested transaction joins, concurrent transactions serialize", async () => {
    const order: string[] = [];
    const db = { run: async () => [] };
    const adapter = createDrizzleAdapter(db, { dialect: "sqlite", driver: "bun-sqlite" });
    const first = adapter.transaction(async (tx) => {
      order.push("first-start");
      await tx.transaction(async () => { order.push("nested"); });
      await new Promise((r) => setTimeout(r, 10));
      order.push("first-end");
    });
    const second = adapter.transaction(async () => { order.push("second"); });
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "nested", "first-end", "second"]);
  });

  it("sync driver without run/execute cannot open a transaction", async () => {
    const adapter = createDrizzleAdapter({}, { dialect: "sqlite", driver: "sql-js" });
    await expect(adapter.transaction(async () => 1))
      .rejects.toThrow(/no run\/execute for transaction control/);
  });

  it("async driver delegates to db.transaction with a tx adapter", async () => {
    const db = {
      transaction: async (cb: any) => cb({ marker: "tx-db" }),
    };
    const adapter = createDrizzleAdapter(db, { dialect: "postgresql", driver: "postgres-js" });
    const seen = await adapter.transaction(async (tx) => {
      expect(tx.getDialect()).toBe("postgresql");
      expect(tx.capabilities().driver).toBe("postgres-js");
      return (tx.getDb() as any).marker;
    });
    expect(seen).toBe("tx-db");
  });
});

describe("findMany argument validation", () => {
  it("negative / fractional limit and offset refuse before querying", async () => {
    const adapter = createDrizzleAdapter({}, { dialect: "sqlite", driver: "libsql" });
    await expect(adapter.findMany(items, { limit: -1 })).rejects.toThrow(/non-negative integer/);
    await expect(adapter.findMany(items, { offset: 1.5 })).rejects.toThrow(/non-negative integer/);
    await expect(adapter.findMany(items, { limit: Number.NaN })).rejects.toThrow(/non-negative integer/);
  });

  it("column helpers expose the table shape", () => {
    const adapter = createDrizzleAdapter({}, { dialect: "sqlite", driver: "libsql" });
    expect(adapter.getColumnNames(items).sort()).toEqual(["id", "title"]);
    expect(adapter.getColumn(items, "title")).toBe((getTableColumns(items) as any).title);
    expect(Object.keys(adapter.getColumns(items)).sort()).toEqual(["id", "title"]);
    expect(adapter.parentIdExpression!(items)).toBeUndefined();
    expect(adapter.supportsBatch()).toBe(false);
    expect(adapter.getSql()).toBeTypeOf("function");
    const ops = adapter.getOperators();
    for (const op of ["eq", "and", "or", "gt", "gte", "lt", "lte", "like", "inArray", "exists", "isNull", "isNotNull"] as const) {
      expect(ops[op]).toBeTypeOf("function");
    }
  });
});

describe("write-result normalization (base)", () => {
  it("isWritePacket distinguishes packets from rows", () => {
    expect(isWritePacket({ affectedRows: 1 })).toBe(true);
    expect(isWritePacket({ insertId: 5 })).toBe(true);
    expect(isWritePacket({ meta: { changes: 1, last_row_id: 4 } })).toBe(true);
    expect(isWritePacket({ rowCount: 1 })).toBe(true);
    expect(isWritePacket([{ affectedRows: 1 }, []])).toBe(false); // tuple unwrapped by normalize
    expect(isWritePacket([{ id: 1 }])).toBe(false);
    expect(isWritePacket({ id: 1 })).toBe(false);
    expect(isWritePacket(null)).toBe(false);
    expect(isWritePacket("x")).toBe(false);
    expect(isWritePacket([])).toBe(false);
  });

  it("normalizeWriteResult: returning rows, packets, tuples, empties", () => {
    expect(normalizeWriteResult([{ id: 1, title: "a" }]))
      .toEqual({ record: { id: 1, title: "a" }, affectedRows: 1 });
    expect(normalizeWriteResult([])).toEqual({ record: null, affectedRows: 0 });
    expect(normalizeWriteResult({ affectedRows: 2, insertId: 9 }))
      .toEqual({ record: null, affectedRows: 2, insertId: 9 });
    expect(normalizeWriteResult([{ affectedRows: 1, insertId: 3 }, []]))
      .toEqual({ record: null, affectedRows: 1, insertId: 3 });
    expect(normalizeWriteResult(null)).toEqual({ record: null, affectedRows: 0 });
    expect(normalizeWriteResult(undefined)).toEqual({ record: null, affectedRows: 0 });
    expect(normalizeWriteResult({ rows: [{ id: 7 }] }))
      .toEqual({ record: { id: 7 }, affectedRows: 1 });
  });

  it("assumedCapabilities: custom adapter without capabilities() gets the conservative contract", () => {
    expect(assumedCapabilities({})).toMatchObject({
      dialect: "sqlite", interactiveTransaction: true, maxParams: 100,
    });
    const declared = {
      capabilities: () => ({
        dialect: "mysql", driver: "mysql2", batch: false,
        interactiveTransaction: true, returning: false, maxParams: 65535,
      }),
    };
    expect(assumedCapabilities(declared)).toMatchObject({ dialect: "mysql", maxParams: 65535 });
  });
});
