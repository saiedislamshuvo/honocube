import { describe, it, expect } from "vitest";
import { createDrizzleAdapter } from "../../src/data/drizzle.js";
import { normalizeWriteResult } from "../../src/data/base.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.2 foundation: WriteResult + capabilities + predicate composition.
// MySQL/PG are mocked-packet verified only (no live server in this suite).
// Packets use the real mysql2 ResultSetHeader shape (incl.
// changedRows) — a header key missing from the packet vocabulary
// once made live MySQL generated-id inserts throw.
const header = (affectedRows: number, insertId: number) => ({
  fieldCount: 0, affectedRows, insertId, info: "",
  serverStatus: 2, warningStatus: 0, changedRows: affectedRows,
});

function mockMysqlDb(packet: any, rows: any[] = [{ id: 7, title: "x" }]) {
  const calls: any[] = [];
  const queryObj: any = {
    where: () => queryObj, limit: () => queryObj, offset: () => queryObj,
    then: (r: any) => r(rows),
  };
  return {
    calls,
    insert: () => ({ values: async (v: any) => { calls.push(["insert", v]); return [packet, []]; } }),
    update: () => ({ set: (v: any) => ({ where: async (w: any) => { calls.push(["update", v, w]); return [packet, []]; } }) }),
    delete: () => ({ where: async (w: any) => { calls.push(["delete", w]); return [packet, []]; } }),
    select: () => ({ from: () => ({ $dynamic: () => queryObj }) }),
  };
}

describe("WriteResult / MySQL packet normalization", () => {
  it("affectedRows=0 update is a CAS miss, never the packet as record", async () => {
    // No row matches the composed predicate on re-read: a real CAS
    // miss. (A matched-but-unchanged row re-reads successfully and
    // reports matched instead \u2014 see dialect-correctness.test.ts.)
    const db = mockMysqlDb(header(0, 0), []);
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    const result = await adapter.updateResult(posts, 7, { title: "y" });
    expect(result.affectedRows).toBe(0);
    expect(result.record).toBeNull();
    const legacy = await adapter.update(posts, 7, { title: "y" });
    expect(legacy).toBeNull();
  });

  it("affectedRows=1 update re-selects by id only", async () => {
    const db = mockMysqlDb(header(1, 0));
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    const result = await adapter.updateResult(posts, 7, { title: "y" });
    expect(result.affectedRows).toBe(1);
    expect(result.record).toEqual({ id: 7, title: "x" });
  });

  it("delete reports affectedRows from the packet", async () => {
    const db = mockMysqlDb(header(0, 0));
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    const result = await adapter.deleteResult(posts, 7);
    expect(result.affectedRows).toBe(0);
    expect(result.record).toBeNull();
  });

  it("insert with client id re-selects by that id (UUID ids work)", async () => {
    const db = mockMysqlDb(header(1, 0), [{ id: "uuid-1", title: "x" }]);
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    const result = await adapter.insertResult(posts, { id: "uuid-1", title: "x" });
    expect(result.record.id).toBe("uuid-1");
    expect(result.affectedRows).toBe(1);
  });

  it("insert with generated id re-selects by insertId (real header shape)", async () => {
    const db = mockMysqlDb(header(1, 7));
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    const result = await adapter.insertResult(posts, { title: "x" });
    expect(result.record).toEqual({ id: 7, title: "x" });
    expect(result.insertId).toBe(7);
  });

  it("insert with unreadable generated id fails loudly, not null record", async () => {
    const db = mockMysqlDb(header(1, 0));
    const adapter: any = createDrizzleAdapter(db as any, { dialect: "mysql" });
    await expect(adapter.insertResult(posts, { title: "x" }))
      .rejects.toThrow(/generated id|client-generated/i);
  });

  it("capabilities are declared; configured != detected dialect throws", async () => {
    const { adapter } = await createTestDb();
    const caps = (adapter as any).capabilities();
    expect(caps.dialect).toBe("sqlite");
    expect(caps.batch).toBe(true);
    expect(caps.interactiveTransaction).toBe(true);
    expect(caps.returning).toBe(true);
    expect(() =>
      createDrizzleAdapter(
        { dialect: { constructor: { name: "PostgresDialect" } } } as any,
        { dialect: "mysql" }
      )
    ).toThrow(/dialect/i);
  });

  it("normalizeWriteResult handles returning rows, packets, D1 meta, rowCount", () => {
    expect(normalizeWriteResult([{ id: 1 }])).toEqual({ record: { id: 1 }, affectedRows: 1 });
    expect(normalizeWriteResult([])).toEqual({ record: null, affectedRows: 0 });
    expect(normalizeWriteResult([header(0, 0), []]).affectedRows).toBe(0);
    expect(normalizeWriteResult([header(1, 42), []]))
      .toMatchObject({ affectedRows: 1, insertId: 42, record: null });
    expect(normalizeWriteResult({ meta: { changes: 1, last_row_id: 9 } }))
      .toMatchObject({ affectedRows: 1, insertId: 9 });
    expect(normalizeWriteResult({ rowCount: 0 }).affectedRows).toBe(0);
    expect(normalizeWriteResult({ rowsAffected: 2 }).affectedRows).toBe(2);
  });

  it("predicate composition: updateStmt never replaces the id predicate", async () => {
    const { adapter } = await createTestDb();
    const a: any = await adapter.insert(posts, { title: "a", version: 1 });
    const b: any = await adapter.insert(posts, { title: "b", version: 1 });
    const ops = adapter.getOperators();
    const versionCol = adapter.getColumn(posts, "version");
    // Predicate mentions version only; id must still be composed in.
    const stmt = (adapter as any).updateStmt(posts, a.id, { title: "changed" }, ops.eq(versionCol, 1));
    await stmt;
    const rowB: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, b.id) });
    expect(rowB.title).toBe("b");
    // deleteStmt composes too
    const del = (adapter as any).deleteStmt(posts, a.id, ops.eq(versionCol, 999));
    const raw = await del;
    expect(normalizeWriteResult(raw).affectedRows).toBe(0);
    const rowA: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, a.id) });
    expect(rowA).not.toBeNull();
  });
});
