import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const schemaPackages = [
  "notifications", "automation", "media", "audit", "webhooks",
  "metadata", "import", "email", "currency", "domains",
];

function readPackageJson(pkg: string) {
  return JSON.parse(readFileSync(join(repoRoot, pkg, "package.json"), "utf8"));
}

describe("Optional-package schema exports and metadata (issue #336)", () => {
  it("only advertises schema modules actually present in source", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      for (const [exportPath, target] of Object.entries(manifest.exports ?? {})) {
        if (typeof target !== "object" || !exportPath.startsWith("./schema/")) continue;
        const dialect = exportPath.slice("./schema/".length);
        const source = join(repoRoot, pkg, "src", "schema", `${dialect}.ts`);
        expect(existsSync(source), `${pkg} advertises non-existent ${source}`).toBe(true);
      }
    }
  });

  it("exports every shipped SQL schema for direct consumer migration flows", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      for (const dialect of ["sqlite", "postgres", "mysql"]) {
        const schemaPath = join(repoRoot, pkg, "schema", `${dialect}.sql`);
        if (!existsSync(schemaPath)) continue;
        expect(manifest.exports[`./schema/${dialect}.sql`], `${pkg} must export its shipped ${dialect} SQL`).toBe(`./schema/${dialect}.sql`);
      }
    }
  });

  it("uses each actual package as its repository directory", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      expect(manifest.repository?.directory).toBe(`packages/${pkg}`);
    }
  });

  it("keeps factory-declared indexes in parity with checked-in SQL (perf B)", () => {
    // Indexes the plugin list/dispatch predicates rely on. Currency
    // needs none: code and (from_code,to_code) are primary keys.
    const expected: Record<string, string[]> = {
      notifications: ["notifications_tenant_recipient_read_created_idx", "notification_rules_resource_enabled_idx"],
      automation: ["automation_rules_resource_enabled_idx", "automation_runs_tenant_timestamp_idx"],
      media: ["media_assets_tenant_collection_record_idx", "media_assets_record_idx"],
      audit: ["audit_logs_tenant_record_timestamp_idx", "audit_logs_record_idx", "audit_logs_timestamp_idx"],
      webhooks: ["webhook_outboxes_status_retry_idx", "webhook_deliveries_tenant_timestamp_idx", "webhook_endpoints_tenant_idx"],
      "metadata": ["metadata_definitions_tenant_resource_idx", "metadata_definitions_tenant_resource_name_unique"],
      email: ["email_templates_tenant_category_locale_idx"],
      domains: ["tenant_domains_tenant_idx", "tenant_domains_domain_unique"],
    };
    for (const pkg of schemaPackages) {
      for (const dialect of ["sqlite", "postgres", "mysql"]) {
        const sqlPath = join(repoRoot, pkg, "schema", `${dialect}.sql`);
        const factoryPath = join(repoRoot, pkg, "src", "schema", `${dialect}.ts`);
        if (!existsSync(sqlPath) || !existsSync(factoryPath)) continue;
        const sql = readFileSync(sqlPath, "utf8");
        const factory = readFileSync(factoryPath, "utf8");
        // Factory-derived SQL quotes identifiers ("..." / `...`);
        // older hand-written SQL does not. Accept both.
        const sqlIndexes = [...sql.matchAll(/(?:UNIQUE )?INDEX (?:IF NOT EXISTS )?["`]?([a-z0-9_]+)["`]?/g)].map((m) => m[1]!);
        const factorySuffixes = [...factory.matchAll(/(?:uniqueIndex|index)\(`\$\{name\}(_[a-z0-9_]+)`\)/g)].map((m) => m[1]!);
        // Every checked-in index is declared by the factory (as
        // `${name}<suffix>`) and vice versa — neither side drifts.
        for (const name of sqlIndexes) {
          expect(factorySuffixes.some((s) => name.endsWith(s)), `${pkg}/${dialect}: SQL index ${name} not declared in factory`).toBe(true);
        }
        for (const suffix of factorySuffixes) {
          expect(sqlIndexes.some((n) => n.endsWith(suffix)), `${pkg}/${dialect}: factory index ${suffix} missing from SQL`).toBe(true);
        }
        for (const name of expected[pkg] ?? []) {
          expect(sqlIndexes, `${pkg}/${dialect} must ship ${name}`).toContain(name);
        }
      }
    }
  });

  it("advertises every real Drizzle adapter and only real adapters", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      const source = join(repoRoot, pkg, "src/drizzle.ts");
      expect(Boolean(manifest.exports["./drizzle"]), `adapter export mismatch in ${pkg}`).toBe(existsSync(source));
      // Table-ports: every table-owning plugin ships all three
      // dialects (factory + SQL gist); import owns no tables.
      for (const dialect of ["sqlite", "postgres", "mysql"]) {
        const advertised = Boolean(manifest.exports[`./schema/${dialect}`]);
        expect(advertised, `${pkg} must ${pkg === "import" ? "not " : ""}advertise ./schema/${dialect}`).toBe(pkg !== "import");
        if (pkg !== "import") {
          expect(manifest.exports[`./schema/${dialect}.sql`]).toBe(`./schema/${dialect}.sql`);
        }
      }
    }
  });
});
