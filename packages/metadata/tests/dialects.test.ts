import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_TENANT_SCOPE, tenantScope, singleTenantScope } from "@honocube/contracts";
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
import { createDrizzleMetadataFieldDefStore } from "../src/drizzle.js";
import {
  createMemoryMetadataFieldDefStore,
  MetadataFieldDuplicateError,
} from "../src/store.js";
import { createMetadataPlugin } from "../src/plugin.js";
import { declareMetadataFieldTable as declareSqlite } from "../src/schema/sqlite.js";
import { declareMetadataFieldTable as declarePostgres } from "../src/schema/postgres.js";
import { declareMetadataFieldTable as declareMysql } from "../src/schema/mysql.js";

/**
 * Table-ports Phase 2 dialect matrix for metadata.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("metadata", "sqlite", "declareMetadataFieldTable", declareSqlite()),
  deriveTableGist("metadata", "postgresql", "declareMetadataFieldTable", declarePostgres()),
  deriveTableGist("metadata", "mysql", "declareMetadataFieldTable", declareMysql()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("custom-field table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_metadata-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("unique (collection, name, tenant) + sentinel in every dialect (mysql SIMULATED shape)", () => {
    for (const dialect of ["sqlite", "postgresql", "mysql"]) {
      expect(gistSql(dialect)).toContain("metadata_definitions_collection_name_tenant_unique");
      expect(gistSql(dialect)).toMatch(/UNIQUE INDEX/);
    }
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`tenant_id` varchar(64) NOT NULL DEFAULT ''");
    expect(gistSql("postgresql")).toContain('"options" jsonb');
    expect(gistSql("postgresql")).toContain('"required" boolean');
  });

  it("plugin store is explicit: missing store fails at construction", () => {
    expect(() => createMetadataPlugin({} as any)).toThrow(/store is required/);
  });

  it("memory store enforces the same uniqueness as the unique index", () => {
    const store = createMemoryMetadataFieldDefStore();
    const def = {
      id: "cf1",
      collection: "posts",
      name: "warrantyMonths",
      label: "Warranty",
      type: "number" as const,
      tenantId: "tenant-a",
    };
    store.create(def);
    // Same (collection, name, tenant), different id: duplicate.
    expect(() => store.create({ ...def, id: "cf2" })).toThrow(MetadataFieldDuplicateError);
    // Same name under another tenant is a different definition.
    store.create({ ...def, id: "cf3", tenantId: "tenant-b" });
    // Unstamped definitions form one bucket.
    store.create({ ...def, id: "cf4", tenantId: undefined });
    expect(() => store.create({ ...def, id: "cf5", tenantId: undefined })).toThrow(
      MetadataFieldDuplicateError
    );
    // Renaming onto a duplicate via update is rejected too.
    store.create({ ...def, id: "cf6", name: "serial" });
    expect(() => store.update("cf6", { name: "warrantyMonths" }, tenantScope("tenant-a"))).toThrow(
      MetadataFieldDuplicateError
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`custom-field store — ${dialectLabel(dialect)}`, () => {
    it("executes gist SQL; typed round-trip, uniqueness, tenant scope", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const table = dialect === "postgresql" ? declarePostgres() : declareSqlite();
      const store = createDrizzleMetadataFieldDefStore({ db: harness.db, table });

      await store.create({
        id: "cf1",
        collection: "posts",
        name: "warrantyMonths",
        label: "Warranty Months",
        type: "number",
        defaultValue: 12,
        required: true,
        position: 1,
        tenantId: "tenant-a",
      });
      await store.create({
        id: "cf2",
        collection: "posts",
        name: "grade",
        label: "Grade",
        type: "select",
        options: ["a", "b"],
        defaultValue: "5",
        required: false,
        position: 2,
        tenantId: "tenant-a",
      });
      // Unstamped (legacy/global) definition: '' sentinel in the table.
      await store.create({
        id: "cf3",
        collection: "posts",
        name: "legacyFlag",
        label: "Legacy",
        type: "boolean",
        defaultValue: true,
      });

      const cf1 = await store.get("cf1", tenantScope("tenant-a"));
      // defaultValue type round-trips: number stays number...
      expect(cf1?.defaultValue).toBe(12);
      expect(cf1?.required).toBe(true);
      const cf2 = await store.get("cf2", tenantScope("tenant-a"));
      // ...string "5" stays a string, options parse, false stays false.
      expect(cf2?.defaultValue).toBe("5");
      expect(cf2?.options).toEqual(["a", "b"]);
      expect(cf2?.required).toBe(false);
      const cf3 = await store.get("cf3", SYSTEM_TENANT_SCOPE);
      expect(cf3?.defaultValue).toBe(true);
      expect(cf3?.tenantId).toBeUndefined();
      // Legacy unstamped visible in single mode, not to a strict tenant.
      expect(await store.get("cf3", singleTenantScope())).toBeDefined();
      expect(await store.get("cf3", tenantScope("tenant-a"))).toBeUndefined();
      expect(await store.get("cf1", tenantScope("tenant-b"))).toBeUndefined();
      expect(await store.list(tenantScope("tenant-a"), "posts")).toHaveLength(2);

      // Duplicate (collection, name, tenant) rejected cleanly...
      await expect(
        store.create({
          id: "cfX",
          collection: "posts",
          name: "warrantyMonths",
          label: "Clone",
          type: "number",
          tenantId: "tenant-a",
        })
      ).rejects.toThrow(MetadataFieldDuplicateError);
      // ...including in the unstamped bucket...
      await expect(
        store.create({
          id: "cfY",
          collection: "posts",
          name: "legacyFlag",
          label: "Clone",
          type: "boolean",
        })
      ).rejects.toThrow(MetadataFieldDuplicateError);
      // ...while the same name under another tenant is fine.
      await store.create({
        id: "cfB",
        collection: "posts",
        name: "warrantyMonths",
        label: "Warranty B",
        type: "number",
        tenantId: "tenant-b",
      });

      const updated = await store.update(
        "cf1",
        { defaultValue: { months: 24 } },
        tenantScope("tenant-a")
      );
      expect(updated?.defaultValue).toEqual({ months: 24 });
      expect((await store.get("cf1", tenantScope("tenant-a")))?.defaultValue).toEqual({
        months: 24,
      });

      await store.clear(tenantScope("tenant-a"));
      expect(await store.list(tenantScope("tenant-a"))).toHaveLength(0);
      expect(await store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(2);
    });
  });
}

describe("custom-field store — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_fields (
      id TEXT PRIMARY KEY, collection TEXT NOT NULL, field_name TEXT NOT NULL,
      label TEXT NOT NULL, type TEXT NOT NULL, options TEXT,
      default_value TEXT, placeholder TEXT, description TEXT,
      is_required INTEGER, position INTEGER, org_id TEXT NOT NULL DEFAULT '',
      UNIQUE (collection, field_name, org_id)
    )`);
    const table = sqliteTable("legacy_fields", {
      id: text("id").primaryKey(),
      collection: text("collection").notNull(),
      fieldName: text("field_name").notNull(),
      label: text("label").notNull(),
      type: text("type").notNull(),
      options: text("options"),
      defaultValue: text("default_value"),
      placeholder: text("placeholder"),
      description: text("description"),
      isRequired: integer("is_required"),
      position: integer("position"),
      orgId: text("org_id").notNull().default(""),
    });
    const store = createDrizzleMetadataFieldDefStore({
      db: harness!.db,
      table,
      columns: { name: "fieldName", required: "isRequired", tenantId: "orgId" },
    });
    await store.create({
      id: "cf1",
      collection: "posts",
      name: "warrantyMonths",
      label: "Warranty",
      type: "number",
      required: true,
      tenantId: "tenant-a",
    });
    const fetched = await store.get("cf1", tenantScope("tenant-a"));
    expect(fetched?.name).toBe("warrantyMonths");
    // Plain-integer required column shaped 1/0, read back as boolean.
    expect(fetched?.required).toBe(true);
    expect(await store.list(tenantScope("tenant-b"))).toHaveLength(0);
  });
});

describe("custom-field store — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert with native JSON options and sentinel tenant", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let selects = 0;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (method === "all") {
        selects++;
        return { rows: [] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleMetadataFieldDefStore({ db, table: declareMysql() });
    await store.create({
      id: "cf1",
      collection: "posts",
      name: "grade",
      label: "Grade",
      type: "select",
      options: ["a", "b"],
      defaultValue: "a",
      required: true,
    });
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`metadata_definitions`");
    expect(insert.params).toContain(JSON.stringify(["a", "b"]));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(["a", "b"])));
    // Unstamped tenant written as '' sentinel, never NULL.
    expect(insert.params).toContain("");
    expect(selects).toBeGreaterThan(0);
  });
});
