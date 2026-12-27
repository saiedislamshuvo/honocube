import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tenantScope } from "@honocube/contracts";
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
import { createDrizzleMediaAssetStore } from "../src/drizzle.js";
import { declareMediaAssetTable as sqliteAssets } from "../src/schema/sqlite.js";
import { declareMediaAssetTable as postgresAssets } from "../src/schema/postgres.js";
import { declareMediaAssetTable as mysqlAssets } from "../src/schema/mysql.js";
import { createMediaPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for media.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 * Attachments table is out of scope this phase (collection/record_id).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("media", "sqlite", "declareMediaAssetTable", sqliteAssets()),
  deriveTableGist("media", "postgresql", "declareMediaAssetTable", postgresAssets()),
  deriveTableGist("media", "mysql", "declareMediaAssetTable", mysqlAssets()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("media table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_media-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("size is bigint on pg/mysql; no TEXT PRIMARY KEY (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain('"size" bigint NOT NULL DEFAULT 0');
    expect(gistSql("postgresql")).toContain('"created_at" timestamptz NULL');
    expect(gistSql("mysql")).toContain("`size` bigint NOT NULL DEFAULT 0");
    expect(gistSql("mysql")).toContain("`created_at` datetime(3) NULL");
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`id` varchar(64) PRIMARY KEY");
  });

  it("adapter fails fast on missing columns; plugin store is explicit", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleMediaAssetStore({ db: {}, table })).toThrow(
      /media asset store: table is missing required column/
    );
    expect(() => createMediaPlugin({} as any)).toThrow(/store is required/);
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

// Past 2 GiB: the int32 size trap this phase fixes.
const asset = {
  id: "med-1",
  filename: "movie.mp4",
  mimeType: "video/mp4",
  size: 3_000_000_000,
  url: "https://cdn.example.com/movie.mp4",
  checksum: "abc123",
  recordId: "3",
  collection: "products",
  tenantId: "tenant-a",
  createdAt: "2026-12-24T10:00:00.000Z",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`media adapter — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL and round-trips tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const store = createDrizzleMediaAssetStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresAssets() : sqliteAssets(),
      });
      await store.create(asset, tenantScope("tenant-a"));
      await store.create({ ...asset, id: "med-2", tenantId: "tenant-b" }, tenantScope("tenant-b"));
      const mine = await store.get("med-1", tenantScope("tenant-a"));
      expect(mine?.size).toBe(3_000_000_000);
      expect(mine?.createdAt).toBe(asset.createdAt);
      expect(await store.get("med-1", tenantScope("tenant-b"))).toBeUndefined();
      expect(await store.list(tenantScope("tenant-a"), { collection: "products", recordId: 3 })).toHaveLength(1);
      const updated = await store.update("med-1", { size: 3_100_000_000 }, tenantScope("tenant-a"));
      expect(updated?.size).toBe(3_100_000_000);
      expect(updated?.updatedAt).toBeTruthy();
    });
  });
}

describe("media adapter — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_media (
      id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime TEXT NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL, path TEXT,
      checksum TEXT, record_id TEXT, collection TEXT, org_id TEXT,
      created_at TEXT, updated_at TEXT
    )`);
    const table = sqliteTable("legacy_media", {
      id: text("id").primaryKey(),
      filename: text("filename").notNull(),
      mime: text("mime").notNull(),
      bytes: integer("bytes").notNull(),
      url: text("url").notNull(),
      path: text("path"),
      checksum: text("checksum"),
      recordId: text("record_id"),
      collection: text("collection"),
      orgId: text("org_id"),
      createdAt: text("created_at"),
      updatedAt: text("updated_at"),
    });
    const store = createDrizzleMediaAssetStore({
      db: harness!.db,
      table,
      columns: { mimeType: "mime", size: "bytes", tenantId: "orgId" },
    });
    await store.create(asset, tenantScope("tenant-a"));
    const mine = await store.get("med-1", tenantScope("tenant-a"));
    expect(mine?.size).toBe(3_000_000_000);
    expect(mine?.mimeType).toBe("video/mp4");
  });
});

describe("media adapter — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates insert/select with bigint size and Date timestamp params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let inserted = false;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (sqlText.startsWith("insert")) inserted = true;
      if (method === "all" && !inserted) return { rows: [] };
      if (method === "all") {
        return { rows: [[
          "med-1", "movie.mp4", "video/mp4", 3_000_000_000,
          asset.url, null, null, 0, "abc123", "3", "products", "tenant-a",
          asset.createdAt.replace("T", " ").replace("Z", ""), null,
        ]] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleMediaAssetStore({ db, table: mysqlAssets() });
    await store.create(asset, tenantScope("tenant-a"));
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`media_assets`");
    expect(insert.params).toContain(3_000_000_000);
    expect(insert.params).toContain("2026-12-24 10:00:00.000");
    const mine = await store.get("med-1", tenantScope("tenant-a"));
    expect(mine?.size).toBe(3_000_000_000);
    expect(mine?.createdAt).toBe(asset.createdAt);
  });
});
