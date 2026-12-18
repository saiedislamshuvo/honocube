/**
 * @honocube/cli — `honocube generate`: emit the checked-in schema DDL for a
 * plugin package (RFC 0002 §8.1, RFC 0003 Phase 6.6).
 *
 * The schema factories (`declareXTable`) are the single column contract; each
 * package checks in generated SQL under `schema/<dialect>.sql`. This CLI
 * copies that SQL to your migrations folder and prints the factory import
 * path for your Drizzle schema. Composing SQL directly from the factories is
 * the documented follow-up — v1 emits exactly what the packages ship.
 *
 * Usage:
 *   honocube generate <plugin> [--dialect sqlite|postgres|mysql] [--out dir]
 *   honocube generate --list
 */

import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

export interface GenerateOptions {
  dialect?: "sqlite" | "postgres" | "mysql";
  out?: string;
}

export interface GenerateResult {
  plugin: string;
  dialect: string;
  files: Array<{ from: string; to: string; sql: string }>;
  factoryImport: string;
}

/** plugin name -> owning package + the Drizzle factory entry path. */
export const PLUGIN_PACKAGES: Record<
  string,
  { pkg: string; factory: string; factoryName: string; tables: string }
> = {
  audit: { pkg: "@honocube/audit", factory: "@honocube/audit/schema/sqlite", factoryName: "declareAuditTable", tables: "audit_logs" },
  webhooks: { pkg: "@honocube/webhooks", factory: "@honocube/webhooks/schema/sqlite", factoryName: "declareOutboxTable / declareWebhookDeliveryTable / declareWebhookEndpointTable", tables: "webhook_outbox, webhook_deliveries, webhook_endpoints" },
  "custom-fields": { pkg: "@honocube/custom-fields", factory: "@honocube/custom-fields/schema/sqlite", factoryName: "declareCustomFieldTable", tables: "custom_fields" },
  notifications: { pkg: "@honocube/notifications", factory: "@honocube/notifications/schema/sqlite", factoryName: "declareNotificationTable / declareNotificationRuleTable", tables: "notifications, notification_rules" },
  automation: { pkg: "@honocube/automation", factory: "@honocube/automation/schema/sqlite", factoryName: "declareAutomationRuleTable / declareAutomationRunTable", tables: "automation_rules, automation_runs" },
  media: { pkg: "@honocube/media", factory: "@honocube/media/schema/sqlite", factoryName: "declareMediaAssetTable", tables: "media_assets" },
  email: { pkg: "@honocube/email", factory: "@honocube/email/schema/sqlite", factoryName: "declareEmailTemplateTable", tables: "email_templates" },
};

export function listPlugins(): string[] {
  return Object.keys(PLUGIN_PACKAGES);
}

export function generate(plugin: string, options: GenerateOptions = {}): GenerateResult {
  const entry = PLUGIN_PACKAGES[plugin];
  if (!entry) {
    throw new Error(
      `Unknown plugin '${plugin}'. Known plugins: ${listPlugins().join(", ")}. (currency, domains and import own no tables.)`
    );
  }
  const dialect = options.dialect ?? "sqlite";
  const require = createRequire(import.meta.url);
  let pkgJson: string;
  try {
    pkgJson = require.resolve(`${entry.pkg}/package.json`);
  } catch {
    throw new Error(
      `Package ${entry.pkg} is not installed. Add it to your project first (yarn add ${entry.pkg}).`
    );
  }
  const pkgRoot = dirname(pkgJson);
  const sqlPath = join(pkgRoot, "schema", `${dialect}.sql`);
  if (!existsSync(sqlPath)) {
    throw new Error(
      `${entry.pkg} ships no ${dialect} schema. Available: ${["sqlite", "postgres", "mysql"]
        .filter((d) => existsSync(join(pkgRoot, "schema", `${d}.sql`)))
        .join(", ") || "none"}.`
    );
  }
  const sql = readFileSync(sqlPath, "utf8");
  const outDir = options.out ?? "./db";
  mkdirSync(outDir, { recursive: true });
  const to = join(outDir, `${dialect}-${plugin}.sql`);
  writeFileSync(to, sql);

  return {
    plugin,
    dialect,
    files: [{ from: sqlPath, to, sql }],
    factoryImport: `${entry.factory.replace("/sqlite", `/${dialect}`)}
  factory: ${entry.factoryName}
  tables:  ${entry.tables}`,
  };
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const args = { plugin: "", dialect: "sqlite", out: "./db", list: false };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--list") args.list = true;
    else if (a === "--dialect") args.dialect = rest[++i] ?? "sqlite";
    else if (a === "--out") args.out = rest[++i] ?? "./db";
    else if (!a.startsWith("--") && !args.plugin) args.plugin = a;
  }
  return args;
}

export function main(argv: string[] = process.argv): number {
  const args = parseArgs(argv);
  if (args.list) {
    for (const f of listPlugins()) {
      const e = PLUGIN_PACKAGES[f]!;
      console.log(`${f.padEnd(15)} ${e.pkg}  (${e.tables})`);
    }
    return 0;
  }
  if (!args.plugin) {
    console.error("Usage: honocube generate <plugin> [--dialect sqlite|postgres|mysql] [--out dir] | --list");
    return 1;
  }
  try {
    const result = generate(args.plugin, { dialect: args.dialect as any, out: args.out });
    for (const f of result.files) {
      console.log(`wrote ${f.to}`);
    }
    console.log(`factory: ${result.factoryImport}`);
    return 0;
  } catch (err: any) {
    console.error(err?.message || String(err));
    return 1;
  }
}

// Run when invoked as the bin entry (not when imported by tests).
import { pathToFileURL } from "node:url";
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (entry === import.meta.url) {
  process.exit(main());
}
