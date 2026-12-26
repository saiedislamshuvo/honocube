import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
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
import { createDrizzleTenantDomainStore } from "../src/drizzle.js";
import { declareTenantDomainTable as sqliteDomains } from "../src/schema/sqlite.js";
import { declareTenantDomainTable as postgresDomains } from "../src/schema/postgres.js";
import { declareTenantDomainTable as mysqlDomains } from "../src/schema/mysql.js";
import { createDomainsPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for domains.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 * The store port is trusted/operator-level (see src/store.ts).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("domains", "sqlite", "declareTenantDomainTable", sqliteDomains()),
  deriveTableGist("domains", "postgresql", "declareTenantDomainTable", postgresDomains()),
  deriveTableGist("domains", "mysql", "declareTenantDomainTable", mysqlDomains()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("domains table gists", () => {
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
      resolve(here, "../../../apps/docs/docs/guides/_domains-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("unique domain index and native JSON on pg/mysql (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain(
      'CREATE UNIQUE INDEX "tenant_domains_domain_unique" ON "tenant_domains" ("domain")'
    );
    expect(gistSql("postgresql")).toContain('"dns_records" jsonb NOT NULL');
    expect(gistSql("mysql")).toContain("`domain` varchar(255) NOT NULL");
    expect(gistSql("mysql")).toContain("`created_at` datetime(3) NOT NULL");
    expect(gistSql("mysql")).toContain(
      "CREATE UNIQUE INDEX `tenant_domains_domain_unique` ON `tenant_domains` (`domain`)"
    );
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
  });

  it("adapter fails fast on missing columns; plugin store/manager is explicit", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleTenantDomainStore({ db: {}, table })).toThrow(
      /tenant domain store: table is missing required column/
    );
    expect(() => createDomainsPlugin({} as any)).toThrow(
      /store or manager is required/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const mapping = {
  id: "dom-1",
  domain: "portal.acme.com",
  tenantId: "tenant-a",
  type: "custom_domain" as const,
  status: "pending" as const,
  isPrimary: true,
  verificationToken: "tok-123",
  dnsRecords: [
    { type: "TXT" as const, name: "_honocube.portal.acme.com", value: "tok-123", status: "pending" as const },
  ],
  sslStatus: "provisioning" as const,
  createdAt: "2026-12-24T10:00:00.000Z",
  updatedAt: "2026-12-24T10:00:00.000Z",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`domains adapter — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL, round-trips, and conflicts on domain reuse", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const store = createDrizzleTenantDomainStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresDomains() : sqliteDomains(),
      });
      await store.save(mapping);
      const got = await store.get("portal.acme.com");
      expect(got?.dnsRecords).toEqual(mapping.dnsRecords);
      expect(got?.isPrimary).toBe(true);
      expect(got?.createdAt).toBe(mapping.createdAt);
      expect(await store.list()).toHaveLength(1);
      // Same id updates in place (upsert).
      await store.save({ ...mapping, status: "active", verifiedAt: "2026-12-24T11:00:00.000Z" });
      expect((await store.get("dom-1"))?.status).toBe("active");
      expect((await store.get("dom-1"))?.verifiedAt).toBe("2026-12-24T11:00:00.000Z");
      // Another tenant re-registering the domain conflicts (409).
      await expect(
        store.save({ ...mapping, id: "dom-2", tenantId: "tenant-b" })
      ).rejects.toMatchObject({ code: "DOMAIN_CONFLICT" });
      expect(await store.delete("portal.acme.com")).toBe(true);
      expect(await store.list()).toHaveLength(0);
    });
  });
}

describe("domains adapter — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_domains (
      id TEXT PRIMARY KEY, host TEXT NOT NULL, org_id TEXT NOT NULL,
      type TEXT NOT NULL, status TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0,
      verification_token TEXT NOT NULL, dns_records TEXT NOT NULL,
      ssl_status TEXT NOT NULL, verified_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, error TEXT
    );
    CREATE UNIQUE INDEX legacy_domains_host_unique ON legacy_domains (host)`);
    const { integer } = await import("drizzle-orm/sqlite-core");
    const table = sqliteTable("legacy_domains", {
      id: text("id").primaryKey(),
      host: text("host").notNull(),
      orgId: text("org_id").notNull(),
      type: text("type").notNull(),
      status: text("status").notNull(),
      isPrimary: integer("is_primary").notNull(),
      verificationToken: text("verification_token").notNull(),
      dnsRecords: text("dns_records").notNull(),
      sslStatus: text("ssl_status").notNull(),
      verifiedAt: text("verified_at"),
      createdAt: text("created_at").notNull(),
      updatedAt: text("updated_at").notNull(),
      error: text("error"),
    });
    const store = createDrizzleTenantDomainStore({
      db: harness!.db,
      table,
      columns: { domain: "host", tenantId: "orgId" },
    });
    await store.save(mapping);
    const got = await store.get("portal.acme.com");
    expect(got?.tenantId).toBe("tenant-a");
    // Plain-integer is_primary: boolean shaped to 0/1 and back.
    expect(got?.isPrimary).toBe(true);
  });
});

describe("domains adapter — mysql (SIMULATED, SQL-generation only)", () => {
  it("inserts, then updates by id on duplicate of the same mapping", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let inserts = 0;
    const row = [
      "dom-1", "portal.acme.com", "tenant-a", "custom_domain", "pending",
      1, "tok-123", mapping.dnsRecords, "provisioning", null,
      mapping.createdAt.replace("T", " ").replace("Z", ""),
      mapping.updatedAt.replace("T", " ").replace("Z", ""), null,
    ];
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (sqlText.startsWith("insert")) {
        inserts++;
        // Second save of the same mapping hits the duplicate key.
        if (inserts > 1) throw new Error("Duplicate entry 'dom-1' for key 'PRIMARY'");
        return { rows: [{ insertId: 0, affectedRows: 1 }] };
      }
      if (method === "all") return { rows: inserts === 0 ? [] : [row] };
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleTenantDomainStore({ db, table: mysqlDomains() });
    await store.save(mapping);
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`tenant_domains`");
    expect(insert.params).toContain(JSON.stringify(mapping.dnsRecords));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(mapping.dnsRecords)));
    // No ON DUPLICATE KEY UPDATE: it would fire on the domain unique
    // key too and could overwrite another tenant's row in a race.
    expect(insert.sql).not.toContain("on duplicate key update");
    await store.save({ ...mapping, status: "active" });
    const update = seen.find((s) => s.sql.startsWith("update"))!;
    expect(update.sql).toContain("`tenant_domains`");
    const got = await store.get("portal.acme.com");
    expect(got?.dnsRecords).toEqual(mapping.dnsRecords);
    expect(got?.createdAt).toBe(mapping.createdAt);
  });
});
