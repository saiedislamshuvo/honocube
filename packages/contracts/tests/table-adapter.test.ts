import { describe, it, expect } from "vitest";
import {
  assertSqlIdentifier,
  createColumnMapper,
} from "../src/table-adapter.js";

const table = {
  id: { name: "id" },
  orgId: { name: "org_id" },
  payload: { name: "payload_json" },
  createdAt: { name: "created_at" },
};

describe("createColumnMapper", () => {
  it("maps canonical fields to renamed properties and SQL names", () => {
    const mapper = createColumnMapper({
      table,
      fields: ["id", "tenantId", "payload"] as const,
      columns: { tenantId: "orgId" },
      owner: "test store",
    });
    expect(mapper.property("tenantId")).toBe("orgId");
    expect(mapper.column("tenantId")).toBe(table.orgId);
    expect(mapper.sqlName("tenantId")).toBe("org_id");
    expect(mapper.sqlName("payload")).toBe("payload_json");
  });

  it("converts values both ways, keyed by property for writes", () => {
    const mapper = createColumnMapper({
      table,
      fields: ["id", "tenantId", "payload"] as const,
      columns: { tenantId: "orgId" },
      transforms: {
        payload: {
          toDb: (v: unknown) => JSON.stringify(v),
          fromDb: (v: unknown) =>
            typeof v === "string" ? JSON.parse(v) : v,
        },
      },
    });
    expect(
      mapper.toDbValues({ tenantId: "t1", payload: { a: 1 } })
    ).toEqual({ orgId: "t1", payload: '{"a":1}' });
    // Drizzle-select row (JS property keys)
    expect(
      mapper.fromDbRow({ id: "1", orgId: "t1", payload: '{"a":1}' })
    ).toEqual({ id: "1", tenantId: "t1", payload: { a: 1 } });
    // Raw-SQL row (SQL column-name keys)
    expect(
      mapper.fromDbRow({ id: "1", org_id: "t1", payload_json: '{"a":1}' })
    ).toEqual({ id: "1", tenantId: "t1", payload: { a: 1 } });
  });

  it("keeps absent fields absent in both directions", () => {
    const mapper = createColumnMapper({
      table,
      fields: ["id", "createdAt"] as const,
    });
    expect(mapper.toDbValues({ id: "1" })).toEqual({ id: "1" });
    expect(mapper.fromDbRow({ id: "1" })).toEqual({ id: "1" });
    // Explicit null is a value, not an absence.
    expect(mapper.toDbValues({ id: null })).toEqual({ id: null });
  });

  it("fails fast listing missing columns and available ones", () => {
    expect(() =>
      createColumnMapper({
        table,
        fields: ["id", "tenantId"] as const,
        owner: "audit log store",
      })
    ).toThrow(/audit log store: table is missing required column\(s\): tenantId/);
    expect(() =>
      createColumnMapper({
        table,
        fields: ["tenantId"] as const,
        columns: { tenantId: "nope" },
      })
    ).toThrow(/tenantId \(mapped to "nope"\)/);
  });

  it("rejects duplicate targets and non-column properties", () => {
    expect(() =>
      createColumnMapper({
        table,
        fields: ["id", "tenantId"] as const,
        columns: { tenantId: "id" },
      })
    ).toThrow(/both map to table property "id"/);
    expect(() =>
      createColumnMapper({
        table: { id: "not-a-column" },
        fields: ["id"] as const,
      })
    ).toThrow(/missing required column/);
    expect(() =>
      createColumnMapper({ table: null as any, fields: ["id"] as const })
    ).toThrow(/table object is required/);
  });

  it("rejects SQL column names that are not plain identifiers", () => {
    expect(() =>
      createColumnMapper({
        table: { id: { name: 'id"; DROP TABLE x; --' } },
        fields: ["id"] as const,
      })
    ).toThrow(/Invalid column name/);
  });
});

describe("assertSqlIdentifier", () => {
  it("accepts plain identifiers and rejects everything else", () => {
    expect(assertSqlIdentifier("honocube_idempotency")).toBe(
      "honocube_idempotency"
    );
    for (const bad of ["", "1abc", "a-b", "a b", 'a"b', "a;b", "a.b"]) {
      expect(() => assertSqlIdentifier(bad)).toThrow(/Invalid table name/);
    }
    expect(() => assertSqlIdentifier("a-b", "column")).toThrow(
      /Invalid column name/
    );
  });
});
