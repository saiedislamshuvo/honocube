#!/usr/bin/env node
/* global process, console */
/**
 * Regenerates this package's schema SQL and docs gist partial from the
 * schema factories (table-ports Phase 2). Gists are derived by
 * @honocube/api's deriveTableGist — the same derivation the kernel
 * tables use — so factory, shipped `.sql` and docs gist cannot
 * disagree. Dev-time only; the package has no runtime kernel dep.
 *
 *   build @honocube/api and @honocube/metadata first (dist must be current)
 *   node packages/metadata/scripts/generate-table-gists.mjs [--check]
 *
 * The test suite enforces the same invariant from source, so a stale
 * file fails tests even if nobody runs this script.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  deriveTableGist,
  renderTableGistsMarkdown,
} from "../../api/dist/schema/gists.js";
import {
  declareMetadataDefinitionTable as SqliteDefinitions,
  declareMetadataTable as SqliteValues,
  declareCustomObjectTable as SqliteObjects,
  declareCustomRecordTable as SqliteRecords,
  declareSettingsTable as SqliteSettings,
} from "../dist/schema/sqlite.js";
import {
  declareMetadataDefinitionTable as PostgresDefinitions,
  declareMetadataTable as PostgresValues,
  declareCustomObjectTable as PostgresObjects,
  declareCustomRecordTable as PostgresRecords,
  declareSettingsTable as PostgresSettings,
} from "../dist/schema/postgres.js";
import {
  declareMetadataDefinitionTable as MysqlDefinitions,
  declareMetadataTable as MysqlValues,
  declareCustomObjectTable as MysqlObjects,
  declareCustomRecordTable as MysqlRecords,
  declareSettingsTable as MysqlSettings,
} from "../dist/schema/mysql.js";

// The values gist uses the conventional example table name; the
// developer renames it after their resource (purchase_order_metadatas
// for a purchase_orders resource) in their own migration.
const EXAMPLE_VALUES_TABLE = "purchase_order_metadatas";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");

const gists = [
  deriveTableGist("metadata", "sqlite", "declareMetadataDefinitionTable", SqliteDefinitions()),
  deriveTableGist("metadata", "postgresql", "declareMetadataDefinitionTable", PostgresDefinitions()),
  deriveTableGist("metadata", "mysql", "declareMetadataDefinitionTable", MysqlDefinitions()),
  deriveTableGist("metadata", "sqlite", "declareMetadataTable", SqliteValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "postgresql", "declareMetadataTable", PostgresValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "mysql", "declareMetadataTable", MysqlValues(EXAMPLE_VALUES_TABLE)),
  deriveTableGist("metadata", "sqlite", "declareCustomObjectTable", SqliteObjects()),
  deriveTableGist("metadata", "postgresql", "declareCustomObjectTable", PostgresObjects()),
  deriveTableGist("metadata", "mysql", "declareCustomObjectTable", MysqlObjects()),
  deriveTableGist("metadata", "sqlite", "declareCustomRecordTable", SqliteRecords()),
  deriveTableGist("metadata", "postgresql", "declareCustomRecordTable", PostgresRecords()),
  deriveTableGist("metadata", "mysql", "declareCustomRecordTable", MysqlRecords()),
  deriveTableGist("metadata", "sqlite", "declareSettingsTable", SqliteSettings()),
  deriveTableGist("metadata", "postgresql", "declareSettingsTable", PostgresSettings()),
  deriveTableGist("metadata", "mysql", "declareSettingsTable", MysqlSettings()),
];

const sqlFile = (dialect, label) =>
  `-- Generated from @honocube/metadata/schema/${label} (declareMetadataDefinitionTable / declareMetadataTable / declareCustomObjectTable / declareCustomRecordTable / declareSettingsTable)\n` +
  `-- by scripts/generate-table-gists.mjs — do not edit by hand.\n` +
  `-- Copy into your migration; Honocube never creates these tables.\n` +
  `-- Rename purchase_order_metadatas after your resource (<resource>_metadatas),\n` +
  `-- one values table per metadata-enabled resource. custom_objects /\n` +
  `-- custom_records are only needed when custom objects are opted in;\n-- settings only when a settings store is opted in.\n` +
  gists
    .filter((g) => g.dialect === dialect)
    .map((g) => g.sql)
    .join("\n") +
  "\n";

const outputs = new Map([
  [resolve(pkg, "schema/sqlite.sql"), sqlFile("sqlite", "sqlite")],
  [resolve(pkg, "schema/postgres.sql"), sqlFile("postgresql", "postgres")],
  [resolve(pkg, "schema/mysql.sql"), sqlFile("mysql", "mysql")],
  [
    resolve(pkg, "../../apps/docs/docs/guides/_metadata-table-gists.md"),
    renderTableGistsMarkdown(gists),
  ],
]);

let stale = false;
for (const [target, rendered] of outputs) {
  if (process.argv.includes("--check")) {
    if (readFileSync(target, "utf8") !== rendered) {
      console.error(`Stale: ${target}`);
      stale = true;
    }
  } else {
    writeFileSync(target, rendered);
    console.log(`Wrote ${target}`);
  }
}
if (stale) process.exit(1);
if (process.argv.includes("--check")) console.log("Metadata table gists are current.");
