import { describe, it, expect } from "vitest";
import {
  applyTablePrefix,
  assertSqlIdentifier,
  createColumnMapper,
  resolveTableName,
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
    expect(assertSqlIdentifier("idempotency_keys")).toBe(
      "idempotency_keys"
    );
    for (const bad of ["", "1abc", "a-b", "a b", 'a"b', "a;b", "a.b"]) {
      expect(() => assertSqlIdentifier(bad)).toThrow(/Invalid table name/);
    }
    expect(() => assertSqlIdentifier("a-b", "column")).toThrow(
      /Invalid column name/
    );
  });
});

import {
  isNativeJsonColumn,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeTimestampForColumn,
  parseTimestampColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeEpochMsForColumn,
  parseEpochMsColumn,
  shapeDecimalForColumn,
  parseDecimalColumn,
  isDecimalColumn,
} from "../src/table-adapter.js";

describe("column shaping helpers (Phase 2)", () => {
  const jsonb = { columnType: "PgJsonb", dataType: "json" };
  const mysqlJson = { columnType: "MySqlJson", dataType: "json" };
  const text = { columnType: "SQLiteText", dataType: "string" };
  const pgTimestamptz = { columnType: "PgTimestampString", dataType: "string" };
  const mysqlTimestamp = { columnType: "MySqlTimestamp", dataType: "date" };
  const sqliteBoolean = { columnType: "SQLiteBoolean", dataType: "boolean" };
  const integer = { columnType: "SQLiteInteger", dataType: "number" };

  it("shapes JSON by column: native value vs JSON text, string payloads round-trip", () => {
    expect(isNativeJsonColumn(jsonb)).toBe(true);
    expect(isNativeJsonColumn(text)).toBe(false);
    expect(shapeJsonForColumn(jsonb, { a: 1 })).toEqual({ a: 1 });
    expect(shapeJsonForColumn(mysqlJson, ["x"])).toEqual(["x"]);
    expect(shapeJsonForColumn(text, { a: 1 })).toBe('{"a":1}');
    // A string payload is stored as a JSON string in text columns so
    // it reads back as a string, never as a parsed document.
    expect(shapeJsonForColumn(text, "plain")).toBe('"plain"');
    expect(parseJsonColumn(shapeJsonForColumn(text, "plain"))).toBe("plain");
    expect(shapeJsonForColumn(jsonb, null)).toBeNull();
    expect(shapeJsonForColumn(text, undefined)).toBeNull();
  });

  it("parses JSON tolerantly: native, JSON text, legacy raw text, NULL", () => {
    expect(parseJsonColumn({ a: 1 })).toEqual({ a: 1 });
    expect(parseJsonColumn('{"a":1}')).toEqual({ a: 1 });
    // Rows written by older adapters stored raw strings in JSON columns.
    expect(parseJsonColumn("raw legacy")).toBe("raw legacy");
    expect(parseJsonColumn(null)).toBeUndefined();
    expect(parseJsonColumn(undefined)).toBeUndefined();
  });

  it("shapes timestamps: Date for date-mode columns, ISO text otherwise", () => {
    const iso = "2026-12-24T10:00:00.000Z";
    const shaped = shapeTimestampForColumn(mysqlTimestamp, iso);
    expect(shaped).toBeInstanceOf(Date);
    expect((shaped as Date).toISOString()).toBe(iso);
    expect(shapeTimestampForColumn(pgTimestamptz, iso)).toBe(iso);
    expect(shapeTimestampForColumn(text, new Date(iso))).toBe(iso);
    expect(shapeTimestampForColumn(mysqlTimestamp, null)).toBeNull();
    // MySQL DATETIME string-mode: UTC wall time, no T/Z literal.
    expect(
      shapeTimestampForColumn(
        { columnType: "MySqlDateTimeString", dataType: "string" },
        "2026-12-24T10:00:00.123Z"
      )
    ).toBe("2026-12-24 10:00:00.123");
    expect(shapeTimestampForColumn(text, "not-a-date")).toBe("not-a-date");
  });

  it("parses timestamps to canonical ISO from Date and pg string output", () => {
    const iso = "2026-12-24T10:00:00.000Z";
    expect(parseTimestampColumn(new Date(iso))).toBe(iso);
    expect(parseTimestampColumn("2026-12-24 10:00:00+00")).toBe(iso);
    // Naive MySQL DATETIME output is UTC wall time, ms preserved.
    expect(parseTimestampColumn("2026-12-24 10:00:00.123")).toBe(
      "2026-12-24T10:00:00.123Z"
    );
    expect(parseTimestampColumn(iso)).toBe(iso);
    expect(parseTimestampColumn(null)).toBeUndefined();
  });

  it("shapes and parses booleans: boolean columns vs plain integers", () => {
    expect(shapeBooleanForColumn(sqliteBoolean, true)).toBe(true);
    expect(shapeBooleanForColumn(integer, true)).toBe(1);
    expect(shapeBooleanForColumn(integer, false)).toBe(0);
    expect(shapeBooleanForColumn(sqliteBoolean, null)).toBeNull();
    expect(parseBooleanColumn(1)).toBe(true);
    expect(parseBooleanColumn(0)).toBe(false);
    expect(parseBooleanColumn("true")).toBe(true);
    expect(parseBooleanColumn(null)).toBeUndefined();
  });

  it("shapes epoch-ms: bigint/integer number, Date or text for BYO columns (Phase 3)", () => {
    const pgBigint = { columnType: "PgBigInt53", dataType: "number" };
    const mysqlTimestamp = { columnType: "MySqlTimestamp", dataType: "date" };
    const ms = 1766570400000; // beyond int32: the overflow trap
    expect(shapeEpochMsForColumn(pgBigint, ms)).toBe(ms);
    expect(shapeEpochMsForColumn(integer, ms)).toBe(ms);
    expect((shapeEpochMsForColumn(mysqlTimestamp, ms) as Date).getTime()).toBe(ms);
    expect(shapeEpochMsForColumn(text, ms)).toBe(String(ms));
    expect(shapeEpochMsForColumn(pgBigint, null)).toBeNull();
    expect(parseEpochMsColumn(ms)).toBe(ms);
    expect(parseEpochMsColumn(String(ms))).toBe(ms);
    expect(parseEpochMsColumn(BigInt(ms))).toBe(ms);
    expect(parseEpochMsColumn(new Date(ms))).toBe(ms);
    expect(parseEpochMsColumn(null)).toBeUndefined();
  });

  it("shapes decimals: exact text for numeric/decimal/text, number for float", () => {
    const pgNumeric = { columnType: "PgNumeric", dataType: "string" };
    const mysqlDecimal = { columnType: "MySqlDecimal", dataType: "string" };
    // SQLite has no exact decimal type: decimal text is the exact
    // storage, so a text column takes the string, never a float.
    const sqliteText = { columnType: "SQLiteText", dataType: "string" };
    const sqliteReal = { columnType: "SQLiteReal", dataType: "number" };
    expect(isDecimalColumn(pgNumeric)).toBe(true);
    expect(isDecimalColumn(sqliteReal)).toBe(false);
    expect(shapeDecimalForColumn(pgNumeric, 0.1)).toBe("0.1");
    expect(shapeDecimalForColumn(mysqlDecimal, 149.5)).toBe("149.5");
    expect(shapeDecimalForColumn(sqliteText, "0.123456789012345678")).toBe(
      "0.123456789012345678"
    );
    expect(shapeDecimalForColumn(sqliteText, "149.5000")).toBe("149.5");
    expect(shapeDecimalForColumn(sqliteReal, 0.1)).toBe(0.1);
    expect(shapeDecimalForColumn(pgNumeric, null)).toBeNull();
    expect(parseDecimalColumn("149.5000000000")).toBe("149.5");
    expect(parseDecimalColumn(0.1)).toBe("0.1");
    expect(parseDecimalColumn(null)).toBeUndefined();
  });
});

describe("createColumnMapper optional fields", () => {
  it("tolerates absent optional columns, uses present ones, mapped means required", () => {
    const legacy = { id: { name: "id" } };
    const mapper = createColumnMapper({
      table: legacy,
      fields: ["id", "source"] as const,
      optionalFields: ["source"],
      owner: "test store",
    });
    expect(mapper.has("id")).toBe(true);
    expect(mapper.has("source")).toBe(false);
    expect(mapper.toDbValues({ id: "1", source: "manual" })).toEqual({ id: "1" });
    expect(mapper.fromDbRow({ id: "1" })).toEqual({ id: "1" });

    const present = createColumnMapper({
      table: { id: { name: "id" }, origin: { name: "origin" } },
      fields: ["id", "source"] as const,
      optionalFields: ["source"],
      columns: { source: "origin" },
    });
    expect(present.has("source")).toBe(true);
    expect(present.toDbValues({ source: "manual" })).toEqual({ origin: "manual" });

    expect(() =>
      createColumnMapper({
        table: legacy,
        fields: ["id", "source"] as const,
        optionalFields: ["source"],
        columns: { source: "origin" },
        owner: "test store",
      })
    ).toThrow(/missing required column/);
  });
});

describe("table naming / optional prefix", () => {
  it("defaults to no prefix, plural plain names", () => {
    expect(resolveTableName("idempotency_keys")).toBe("idempotency_keys");
    expect(resolveTableName("audit_logs", {})).toBe("audit_logs");
    expect(applyTablePrefix(undefined, "write_guards")).toBe("write_guards");
    expect(applyTablePrefix("", "naming_counters")).toBe("naming_counters");
  });

  it("applies a developer prefix consistently, never double", () => {
    expect(resolveTableName("audit_logs", { tablePrefix: "app_" })).toBe("app_audit_logs");
    expect(resolveTableName("audit_logs", "my_logs", { tablePrefix: "app_" })).toBe("app_my_logs");
    expect(resolveTableName("audit_logs", "app_audit_logs", { tablePrefix: "app_" })).toBe("app_audit_logs");
    expect(resolveTableName("audit_logs", "my_logs")).toBe("my_logs");
  });

  it("rejects invalid prefixes and names loudly", () => {
    expect(() => applyTablePrefix("app-; DROP", "audit_logs")).toThrow(/tablePrefix/);
    expect(() => resolveTableName("audit logs")).toThrow(/Invalid table name/);
  });
});
