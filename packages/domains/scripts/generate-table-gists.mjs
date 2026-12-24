#!/usr/bin/env node
/* global process, console */
/**
 * Regenerates this package's schema SQL and docs gist partial from the
 * schema factories (table-ports Phase 3). Gists are derived by
 * @honocube/api's deriveTableGist — the same derivation the kernel
 * tables use — so factory, shipped `.sql` and docs gist cannot
 * disagree. Dev-time only; the package has no runtime kernel dep.
 *
 *   build @honocube/api and @honocube/domains first (dist must be current)
 *   node packages/domains/scripts/generate-table-gists.mjs [--check]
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
  declareTenantDomainTable as Sqlite0,
} from "../dist/schema/sqlite.js";
import {
  declareTenantDomainTable as Postgres0,
} from "../dist/schema/postgres.js";
import {
  declareTenantDomainTable as Mysql0,
} from "../dist/schema/mysql.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");

const gists = [
  deriveTableGist("domains", "sqlite", "declareTenantDomainTable", Sqlite0()),
  deriveTableGist("domains", "postgresql", "declareTenantDomainTable", Postgres0()),
  deriveTableGist("domains", "mysql", "declareTenantDomainTable", Mysql0()),
];

const sqlFile = (dialect, label) =>
  `-- Generated from @honocube/domains/schema/${label} (declareTenantDomainTable)\n` +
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
    resolve(pkg, "../../apps/docs/docs/guides/_domains-table-gists.md"),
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
if (process.argv.includes("--check")) console.log("domains table gists are current.");
