import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const schemaPackages = [
  "notifications",
  "automation",
  "media",
  "audit",
  "webhooks",
  "custom-fields",
  "import",
  "email",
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

  it("uses each actual package as its repository directory, not a copied audit path", () => {
    for (const pkg of schemaPackages) {
      const manifest = readPackageJson(pkg);
      expect(manifest.repository?.directory).toBe(`packages/${pkg}`);
    }
  });

  it("maps memory-backed feature schema names to their actual dialect support", () => {
    for (const pkg of ["notifications", "automation", "media"]) {
      const manifest = readPackageJson(pkg);
      expect(manifest.exports["./schema/postgres"]).toBeUndefined();
      expect(manifest.exports["./schema/mysql"]).toBeUndefined();
      expect(manifest.exports["./schema/sqlite"]).toBeDefined();
    for (const pkg of ["notifications", "automation", "media"]) {
      const manifest = readPackageJson(pkg);
      if (manifest.exports["./drizzle"]) {
        expect(existsSync(join(repoRoot, pkg, "src/drizzle.ts"))).toBe(true);
      } else {
        expect(existsSync(join(repoRoot, pkg, "src/drizzle.ts"))).toBe(false);
      }
    }
    }
  });
});
