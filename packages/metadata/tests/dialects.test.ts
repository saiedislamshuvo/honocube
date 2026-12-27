import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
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
import {
  createDrizzleCustomObjectStore,
  createDrizzleCustomRecordStore,
  createDrizzleMetadataDefinitionStore,
  createDrizzleMetadataValueStore,
} from "../src/drizzle.js";
import { createCustomObjectService } from "../src/custom-objects.js";
import {
  createMemoryMetadataDefinitionStore,
  MetadataDefinitionDuplicateError,
} from "../src/store.js";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  declareMetadataDefinitionTable as declareSqliteDefs,
  declareMetadataTable as declareSqliteValues,
  declareCustomObjectTable as declareSqliteObjects,
  declareCustomRecordTable as declareSqliteRecords,
  declareSettingsTable as declareSqliteSettings,
} from "../src/schema/sqlite.js";
import {
  declareMetadataDefinitionTable as declarePostgresDefs,
  declareMetadataTable as declarePostgresValues,
  declareCustomObjectTable as declarePostgresObjects,
  declareCustomRecordTable as declarePostgresRecords,
  declareSettingsTable as declarePostgresSettings,
} from "../src/schema/postgres.js";
import {
  declareMetadataDefinitionTable as declareMysqlDefs,
  declareMetadataTable as declareMysqlValues,
  declareCustomObjectTable as declareMysqlObjects,
  declareCustomRecordTable as declareMysqlRecords,
  declareSettingsTable as declareMysqlSettings,
} from "../src/schema/mysql.js";

/**
 * Table-ports dialect matrix for metadata (definitions + per-resource
 * values). Tiers, labelled honestly: sqlite live, postgresql live
 * via pglite, d1 live via miniflare (optional scratch drivers,
 * skipped by name when absent), mysql SIMULATED/SQL-generation only
 * (mysql-proxy packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLE_VALUES_TABLE = "purchase_order_metadatas";
const gists = [
  deriveTableGist("metadata", "sqlite", "declareMetadataDefinitionTable", declareSqliteDefs()),
  deriveTableGist("metadata", "postgresql", "declareMetadataDefinitionTable", declarePostgresDefs()),
  deriveTableGist("metadata", "mysql", "declareMetadataDefinitionTable", declareMysqlDefs()),
  deriveTableGist("metadata", "sqlite", "declareMetadataTable", declareSqliteValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "postgresql", "declareMetadataTable", declarePostgresValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "mysql", "declareMetadataTable", declareMysqlValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "sqlite", "declareCustomObjectTable", declareSqliteObjects()),
  deriveTableGist("metadata", "postgresql", "declareCustomObjectTable", declarePostgresObjects()),
  deriveTableGist("metadata", "mysql", "declareCustomObjectTable", declareMysqlObjects()),
  deriveTableGist("metadata", "sqlite", "declareCustomRecordTable", declareSqliteRecords()),
  deriveTableGist("metadata", "postgresql", "declareCustomRecordTable", declarePostgresRecords()),
  deriveTableGist("metadata", "mysql", "declareCustomRecordTable", declareMysqlRecords()),
  deriveTableGist("metadata", "sqlite", "declareSettingsTable", declareSqliteSettings()),
  deriveTableGist("metadata", "postgresql", "declareSettingsTable", declarePostgresSettings()),
  deriveTableGist("metadata", "mysql", "declareSettingsTable", declareMysqlSettings()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("metadata table gists", () => {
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

  it("unique (tenant, resource, name) definitions + (record, tenant) values in every dialect (mysql SIMULATED shape)", () => {
    for (const dialect of ["sqlite", "postgresql", "mysql"]) {
      expect(gistSql(dialect)).toContain(
        "metadata_definitions_tenant_resource_name_unique"
      );
      expect(gistSql(dialect)).toContain(
        "metadata_definitions_tenant_resource_idx"
      );
      expect(gistSql(dialect)).toContain("purchase_order_metadatas_record_tenant_unique");
      expect(gistSql(dialect)).toContain("custom_objects_tenant_name_unique");
      expect(gistSql(dialect)).toContain("custom_records_tenant_object_idx");
      expect(gistSql(dialect)).toMatch(/UNIQUE INDEX/);
    }
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`tenant_id` varchar(64) NOT NULL DEFAULT ''");
    expect(gistSql("postgresql")).toContain('"options" jsonb');
    expect(gistSql("postgresql")).toContain('"values" jsonb');
    expect(gistSql("postgresql")).toContain('"required" boolean');
    expect(gistSql("postgresql")).toContain('"fields" jsonb');
    expect(gistSql("mysql")).toContain("`fields` json");
  });

  it("values factory requires the developer's table name", () => {
    // Plural per-resource name, no default, optional prefix only:
    // a missing/empty name gets the guidance error in every dialect,
    // never a generic identifier error about "undefined".
    for (const declare of [declareSqliteValues, declarePostgresValues, declareMysqlValues]) {
      expect(() => declare(undefined as any)).toThrow(/table name is required/);
      expect(() => declare("")).toThrow(/purchase_order_metadatas/);
    }
    // A supplied name still takes the optional prefix exactly once.
    const prefixed = deriveTableGist(
      "metadata",
      "sqlite",
      "declareMetadataTable",
      declareSqliteValues("purchase_order_metadatas", { tablePrefix: "app_" })
    );
    expect(prefixed.sql).toContain('"app_purchase_order_metadatas"');
    expect(prefixed.sql).not.toContain("app_app_");
  });

  it("plugin stores are explicit: missing stores fail at construction", () => {
    expect(() => createMetadataPlugin({} as any)).toThrow(/definitions store is required/);
  });

  it("memory definition store enforces the same uniqueness as the unique index", () => {
    const store = createMemoryMetadataDefinitionStore();
    const def = {
      id: "md1",
      resource: "purchase_orders",
      name: "warrantyMonths",
      label: "Warranty",
      type: "number" as const,
    };
    store.create(SYSTEM_TENANT_SCOPE, def);
    // Same owner + same (resource, name) is a duplicate...
    expect(() =>
      store.create(SYSTEM_TENANT_SCOPE, { ...def, id: "md2" })
    ).toThrow(MetadataDefinitionDuplicateError);
    // ...but a tenant may define the same field (it shadows the
    // shared one), and two tenants may each define it.
    store.create(tenantScope("tenant-a"), { ...def, id: "md3" });
    store.create(tenantScope("tenant-b"), { ...def, id: "md4" });
    expect(() =>
      store.create(tenantScope("tenant-a"), { ...def, id: "md5" })
    ).toThrow(MetadataDefinitionDuplicateError);
    store.create(SYSTEM_TENANT_SCOPE, { ...def, id: "md6", name: "serial" });
    expect(() =>
      store.update(SYSTEM_TENANT_SCOPE, "md6", { name: "warrantyMonths" })
    ).toThrow(MetadataDefinitionDuplicateError);
    // Visibility: tenant sees shared + own, never another tenant's.
    expect(
      store
        .list(tenantScope("tenant-a"))
        .map((d: any) => d.id)
        .sort()
    ).toEqual(["md1", "md3", "md6"]);
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`metadata stores — ${dialectLabel(dialect)}`, () => {
    it("executes gist SQL; typed round-trip, shared + tenant definitions, tenant-scoped values upsert", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const defTable =
        dialect === "postgresql" ? declarePostgresDefs() : declareSqliteDefs();
      const valTable =
        dialect === "postgresql"
          ? declarePostgresValues(EXAMPLE_VALUES_TABLE)
          : declareSqliteValues(EXAMPLE_VALUES_TABLE);
      const definitions = createDrizzleMetadataDefinitionStore({
        db: harness.db,
        table: defTable,
      });
      const values = createDrizzleMetadataValueStore({
        db: harness.db,
        table: valTable,
        resource: "purchase_orders",
      });

      await definitions.create(SYSTEM_TENANT_SCOPE, {
        id: "md1",
        resource: "purchase_orders",
        name: "warrantyMonths",
        label: "Warranty Months",
        type: "number",
        defaultValue: 12,
        required: true,
        position: 1,
      });
      await definitions.create(SYSTEM_TENANT_SCOPE, {
        id: "md2",
        resource: "purchase_orders",
        name: "grade",
        label: "Grade",
        type: "select",
        options: ["a", "b"],
        defaultValue: "5",
        required: false,
        position: 2,
      });
      await definitions.create(SYSTEM_TENANT_SCOPE, {
        id: "md3",
        resource: "purchase_orders",
        name: "legacyFlag",
        label: "Legacy",
        type: "boolean",
        defaultValue: true,
      });

      const md1 = await definitions.get(SYSTEM_TENANT_SCOPE, "md1");
      expect(md1?.defaultValue).toBe(12);
      expect(md1?.required).toBe(true);
      const md2 = await definitions.get(SYSTEM_TENANT_SCOPE, "md2");
      expect(md2?.defaultValue).toBe("5");
      expect(md2?.options).toEqual(["a", "b"]);
      expect(md2?.required).toBe(false);
      const md3 = await definitions.get(SYSTEM_TENANT_SCOPE, "md3");
      expect(md3?.defaultValue).toBe(true);
      expect((md3 as any)?.tenantId).toBeUndefined();
      // Shared definitions are visible to every tenant.
      expect(
        await definitions.list(tenantScope("tenant-a"), "purchase_orders")
      ).toHaveLength(3);
      // A tenant definition round-trips its tenant stamp, shadows
      // by (resource, name) without duplicating, and is invisible
      // to other tenants in this dialect's live store.
      await definitions.create(tenantScope("tenant-a"), {
        id: "md-a-warranty",
        resource: "purchase_orders",
        name: "warrantyMonths",
        label: "Warranty (A)",
        type: "text",
      });
      const shadow = await definitions.get(
        tenantScope("tenant-a"),
        "md-a-warranty"
      );
      expect(shadow?.tenantId).toBe("tenant-a");
      expect(shadow?.type).toBe("text");
      expect(
        await definitions.get(tenantScope("tenant-b"), "md-a-warranty")
      ).toBeUndefined();
      expect(
        await definitions.list(tenantScope("tenant-a"), "purchase_orders")
      ).toHaveLength(4);
      expect(
        await definitions.list(tenantScope("tenant-b"), "purchase_orders")
      ).toHaveLength(3);

      await expect(
        definitions.create(SYSTEM_TENANT_SCOPE, {
          id: "mdX",
          resource: "purchase_orders",
          name: "warrantyMonths",
          label: "Clone",
          type: "number",
        })
      ).rejects.toThrow(MetadataDefinitionDuplicateError);

      // Values: one row per (record, tenant), upsert replaces.
      const first = await values.set(tenantScope("tenant-a"), "42", {
        warrantyMonths: 24,
        grade: "b",
      });
      expect(first.resource).toBe("purchase_orders");
      const second = await values.set(tenantScope("tenant-a"), "42", {
        warrantyMonths: 36,
      });
      expect(second.createdAt).toBe(first.createdAt);
      expect(second.updatedAt).toBeGreaterThanOrEqual(first.updatedAt);
      expect((await values.get(tenantScope("tenant-a"), "42"))?.values).toEqual({
        warrantyMonths: 36,
      });
      // Another tenant's row for the same record is separate/invisible.
      expect(await values.get(tenantScope("tenant-b"), "42")).toBeUndefined();
      await values.set(tenantScope("tenant-b"), "42", { warrantyMonths: 6 });
      expect((await values.get(tenantScope("tenant-a"), "42"))?.values).toEqual({
        warrantyMonths: 36,
      });
      expect(await values.delete(tenantScope("tenant-b"), "42")).toBe(true);
      expect((await values.get(tenantScope("tenant-a"), "42"))?.values).toEqual({
        warrantyMonths: 36,
      });

      // Custom objects on the same live dialect: shared object,
      // tenant records isolated, query + delete guard via service.
      const custom = createCustomObjectService({
        objects: createDrizzleCustomObjectStore({
          db: harness.db,
          table:
            dialect === "postgresql"
              ? declarePostgresObjects()
              : declareSqliteObjects(),
        }),
        records: createDrizzleCustomRecordStore({
          db: harness.db,
          table:
            dialect === "postgresql"
              ? declarePostgresRecords()
              : declareSqliteRecords(),
        }),
      });
      await custom.createObject(SYSTEM_TENANT_SCOPE, {
        id: "co1",
        name: "projects",
        label: "Project",
        fields: [
          { id: "f1", name: "title", label: "Title", type: "text", required: true },
          { id: "f2", name: "budget", label: "Budget", type: "number" },
        ],
      });
      const recA = await custom.createRecord(tenantScope("tenant-a"), "projects", {
        title: "Alpha",
        budget: 100,
      });
      await custom.createRecord(tenantScope("tenant-b"), "projects", {
        title: "Beta",
        budget: 200,
      });
      expect(
        (await custom.listRecords(tenantScope("tenant-a"), "projects")).total
      ).toBe(1);
      expect(
        await custom.getRecord(tenantScope("tenant-b"), "projects", recA.id)
      ).toBeUndefined();
      expect(
        (
          await custom.listRecords(tenantScope("tenant-a"), "projects", {
            filter: { budget: "100" },
            search: "alp",
          })
        ).total
      ).toBe(1);
      await expect(
        custom.deleteObject(SYSTEM_TENANT_SCOPE, "projects")
      ).rejects.toThrow(/still has 2 record/);

      // Tenant clear removes only its own; system clear removes all.
      await definitions.clear(tenantScope("tenant-a"));
      expect(
        await definitions.list(SYSTEM_TENANT_SCOPE, "purchase_orders")
      ).toHaveLength(3);
      await definitions.clear(SYSTEM_TENANT_SCOPE);
      expect(await definitions.list(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
      await values.clear(tenantScope("tenant-a"));
      expect(await values.get(tenantScope("tenant-a"), "42")).toBeUndefined();
    });
  });
}

describe("metadata stores — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto existing tables' properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_defs (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, field_name TEXT NOT NULL,
      label TEXT NOT NULL, type TEXT NOT NULL, options TEXT,
      default_value TEXT, placeholder TEXT, description TEXT,
      is_required INTEGER, position INTEGER, org_id TEXT NOT NULL DEFAULT '',
      UNIQUE (resource, field_name, org_id)
    )`);
    await harness!.execSql(`CREATE TABLE po_meta (
      id TEXT PRIMARY KEY, po_id TEXT NOT NULL, org_id TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE (po_id, org_id)
    )`);
    const defTable = sqliteTable("legacy_defs", {
      id: text("id").primaryKey(),
      resource: text("resource").notNull(),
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
    const definitions = createDrizzleMetadataDefinitionStore({
      db: harness!.db,
      table: defTable,
      columns: { name: "fieldName", required: "isRequired", tenantId: "orgId" },
    });
    await definitions.create(tenantScope("tenant-a"), {
      id: "md1",
      resource: "purchase_orders",
      name: "warrantyMonths",
      label: "Warranty",
      type: "number",
      required: true,
    });
    const fetched = await definitions.get(tenantScope("tenant-a"), "md1");
    expect(fetched?.name).toBe("warrantyMonths");
    expect(fetched?.required).toBe(true);
    expect(await definitions.list(tenantScope("tenant-a"))).toHaveLength(1);
    expect(fetched?.tenantId).toBe("tenant-a");
    expect(
      await definitions.get(tenantScope("tenant-b"), "md1")
    ).toBeUndefined();

    const valTable = sqliteTable("po_meta", {
      id: text("id").primaryKey(),
      poId: text("po_id").notNull(),
      orgId: text("org_id").notNull().default(""),
      payload: text("payload").notNull(),
      createdAt: integer("created_at").notNull(),
      updatedAt: integer("updated_at").notNull(),
    });
    const values = createDrizzleMetadataValueStore({
      db: harness!.db,
      table: valTable,
      resource: "purchase_orders",
      columns: { recordId: "poId", tenantId: "orgId", values: "payload" },
    });
    await values.set(tenantScope("tenant-a"), "42", { warrantyMonths: 24 });
    expect((await values.get(tenantScope("tenant-a"), "42"))?.values).toEqual({
      warrantyMonths: 24,
    });
    expect(await values.get(tenantScope("tenant-b"), "42")).toBeUndefined();
  });
});

describe("metadata stores — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates inserts with native JSON; definitions and values carry the tenant stamp", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (method === "all") return { rows: [] };
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const definitions = createDrizzleMetadataDefinitionStore({
      db,
      table: declareMysqlDefs(),
    });
    await definitions.create(SYSTEM_TENANT_SCOPE, {
      id: "md1",
      resource: "purchase_orders",
      name: "grade",
      label: "Grade",
      type: "select",
      options: ["a", "b"],
      defaultValue: "a",
      required: true,
    });
    const defInsert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(defInsert.sql).toContain("`metadata_definitions`");
    expect(defInsert.params).toContain(JSON.stringify(["a", "b"]));
    expect(defInsert.params).not.toContain(JSON.stringify(JSON.stringify(["a", "b"])));
    expect(defInsert.sql).toContain("tenant_id");
    // Shared definition: the '' sentinel, like unstamped values.
    expect(defInsert.params).toContain("");

    seen.length = 0;
    const values = createDrizzleMetadataValueStore({
      db,
      table: declareMysqlValues(EXAMPLE_VALUES_TABLE),
      resource: "purchase_orders",
    });
    await values.set(tenantScope("tenant-a"), "42", { grade: "b" });
    const valInsert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(valInsert.sql).toContain("`purchase_order_metadatas`");
    expect(valInsert.params).toContain(JSON.stringify({ grade: "b" }));
    expect(valInsert.params).toContain("tenant-a");

    seen.length = 0;
    const objects = createDrizzleCustomObjectStore({
      db,
      table: declareMysqlObjects(),
    });
    await objects.create(tenantScope("tenant-a"), {
      id: "co1",
      name: "projects",
      label: "Project",
      fields: [{ id: "f1", name: "title", label: "Title", type: "text" }],
    });
    const objectInsert = seen.find((entry) => entry.sql.startsWith("insert"))!;
    expect(objectInsert.sql).toContain("`custom_objects`");
    expect(objectInsert.params).toContain("tenant-a");
    expect(objectInsert.params).toContain(
      JSON.stringify([{ id: "f1", name: "title", label: "Title", type: "text" }])
    );

    seen.length = 0;
    const records = createDrizzleCustomRecordStore({
      db,
      table: declareMysqlRecords(),
    });
    await records.create(tenantScope("tenant-a"), {
      id: "cr1",
      objectName: "projects",
      values: { title: "Alpha" },
      createdAt: 1,
      updatedAt: 1,
    });
    const recordInsert = seen.find((entry) => entry.sql.startsWith("insert"))!;
    expect(recordInsert.sql).toContain("`custom_records`");
    expect(recordInsert.params).toContain(JSON.stringify({ title: "Alpha" }));
    expect(recordInsert.params).toContain("tenant-a");
  });
});
