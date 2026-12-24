#!/usr/bin/env node
/* global process, console */
/**
 * Regenerates this package's schema SQL and docs gist partial from the
 * schema factories (table-ports Phase 3). Gists are derived by
 * @honocube/api's deriveTableGist — the same derivation the kernel
 * tables use — so factory, shipped `.sql` and docs gist cannot
 * disagree. Dev-time only; the package has no runtime kernel dep.
 *
 *   build @honocube/api and @honocube/notifications first (dist must be current)
 *   node packages/notifications/scripts/generate-table-gists.mjs [--check]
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
  declareNotificationTable as Sqlite0,
  declareNotificationRuleTable as Sqlite1,
} from "../dist/schema/sqlite.js";
import {
  declareNotificationTable as Postgres0,
  declareNotificationRuleTable as Postgres1,
} from "../dist/schema/postgres.js";
import {
  declareNotificationTable as Mysql0,
  declareNotificationRuleTable as Mysql1,
} from "../dist/schema/mysql.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");

const gists = [
  deriveTableGist("notifications", "sqlite", "declareNotificationTable", Sqlite0()),
  deriveTableGist("notifications", "postgresql", "declareNotificationTable", Postgres0()),
  deriveTableGist("notifications", "mysql", "declareNotificationTable", Mysql0()),
  deriveTableGist("notifications", "sqlite", "declareNotificationRuleTable", Sqlite1()),
  deriveTableGist("notifications", "postgresql", "declareNotificationRuleTable", Postgres1()),
  deriveTableGist("notifications", "mysql", "declareNotificationRuleTable", Mysql1()),
];

const sqlFile = (dialect, label) =>
  `-- Generated from @honocube/notifications/schema/${label} (declareNotificationTable / declareNotificationRuleTable)\n` +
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
    resolve(pkg, "../../apps/docs/docs/guides/_notifications-table-gists.md"),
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
if (process.argv.includes("--check")) console.log("notifications table gists are current.");
