import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const schemaPackages = [
  "notifications", "automation", "media", "audit", "webhooks",
  "custom-fields", "import", "email", "currency", "domains",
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

  it("advertises every real Drizzle adapter and only real adapters", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      const source = join(repoRoot, pkg, "src/drizzle.ts");
      expect(Boolean(manifest.exports["./drizzle"]), `adapter export mismatch in ${pkg}`).toBe(existsSync(source));
      // No unverified dialect is advertised merely because another package ships it.
      if (pkg !== "audit" && pkg !== "webhooks" && pkg !== "custom-fields") {
        expect(manifest.exports["./schema/postgres"]).toBeUndefined();
        expect(manifest.exports["./schema/mysql"]).toBeUndefined();
      }
    }
  });
});
