#!/usr/bin/env node
/* global process, console */
/**
 * Regenerates the docs kernel-table gists partial from the schema
 * factories (table-ports Phase 0). Gists are derived in
 * src/schema/gists.ts; this script only writes the rendered markdown.
 *
 *   yarn workspace @honocube/api build        # dist must be current
 *   node packages/api/scripts/generate-table-gists.mjs [--check]
 *
 * --check exits non-zero when the checked-in partial is stale. The
 * test suite enforces the same invariant from source, so a stale
 * partial fails tests even if nobody runs this script.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  kernelTableGists,
  renderTableGistsMarkdown,
} from "../dist/schema/gists.js";

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(
  here,
  "../../../apps/docs/docs/guides/_kernel-table-gists.md"
);
const rendered = renderTableGistsMarkdown(kernelTableGists());

if (process.argv.includes("--check")) {
  const current = readFileSync(target, "utf8");
  if (current !== rendered) {
    console.error(
      `Stale: ${target}\nRegenerate with: node packages/api/scripts/generate-table-gists.mjs`
    );
    process.exit(1);
  }
  console.log("Kernel table gists partial is current.");
} else {
  writeFileSync(target, rendered);
  console.log(`Wrote ${target}`);
}
