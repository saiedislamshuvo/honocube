#!/usr/bin/env node
/* global process, console */
/**
 * Regenerates this package's schema SQL and docs gist partial from the
 * schema factories (table-ports Phase 3). Gists are derived by
 * @honocube/api's deriveTableGist — the same derivation the kernel
 * tables use — so factory, shipped `.sql` and docs gist cannot
 * disagree. Dev-time only; the package has no runtime kernel dep.
 *
 *   build @honocube/api and @honocube/automation first (dist must be current)
 *   node packages/automation/scripts/generate-table-gists.mjs [--check]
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
  declareAutomationRuleTable as Sqlite0,
  declareAutomationRunTable as Sqlite1,
} from "../dist/schema/sqlite.js";
import {
  declareAutomationRuleTable as Postgres0,
  declareAutomationRunTable as Postgres1,
} from "../dist/schema/postgres.js";
import {
  declareAutomationRuleTable as Mysql0,
  declareAutomationRunTable as Mysql1,
} from "../dist/schema/mysql.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");

const gists = [
  deriveTableGist("automation", "sqlite", "declareAutomationRuleTable", Sqlite0()),
  deriveTableGist("automation", "postgresql", "declareAutomationRuleTable", Postgres0()),
  deriveTableGist("automation", "mysql", "declareAutomationRuleTable", Mysql0()),
  deriveTableGist("automation", "sqlite", "declareAutomationRunTable", Sqlite1()),
  deriveTableGist("automation", "postgresql", "declareAutomationRunTable", Postgres1()),
  deriveTableGist("automation", "mysql", "declareAutomationRunTable", Mysql1()),
];

const sqlFile = (dialect, label) =>
  `-- Generated from @honocube/automation/schema/${label} (declareAutomationRuleTable / declareAutomationRunTable)\n` +
  `-- by scripts/generate-table-gists.mjs — do not edit by hand.\n` +
  `-- Copy into your migration; Honocube never creates these tables.\n` +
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
    resolve(pkg, "../../apps/docs/docs/guides/_automation-table-gists.md"),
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
if (process.argv.includes("--check")) console.log("automation table gists are current.");
