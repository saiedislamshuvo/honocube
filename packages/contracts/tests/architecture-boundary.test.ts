import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

function manifest(pkg: string) {
  return JSON.parse(readFileSync(join(repoRoot, pkg, "package.json"), "utf8"));
}

function sourceFiles(root: string): string[] {
  return readdirSync(root).flatMap((entry) => {
    const path = join(root, entry);
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : /\.(?:ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts") ? [path] : [];
  });
}

describe("kernel architecture boundaries (RFC 0002)", () => {
  it("has no @honocube/api runtime dependency or import in headless core", () => {
    expect(manifest("core").dependencies?.["@honocube/api"]).toBeUndefined();
    for (const path of sourceFiles(join(repoRoot, "core/src"))) {
      const text = readFileSync(path, "utf8");
      expect(
        /(?:from|import\s*\()\s*["']@honocube\/api(?:\/|["'])/.test(text),
        relative(repoRoot, path),
      ).toBe(false);
    }
  });

  it("prevents accidental runtime package dependencies in shared contracts", () => {
    const pkg = manifest("contracts");
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
  });

  it("extracts feature table factories and storage adapters out of the kernel", () => {
    for (const pkg of ["notifications", "automation", "media"]) {
      expect(readdirSync(join(repoRoot, pkg, "src/schema"))).toContain("sqlite.ts");
    }
    for (const pkg of ["audit", "webhooks", "custom-fields"]) {
      expect(readdirSync(join(repoRoot, pkg, "src"))).toContain("drizzle.ts");
    }
  });
});
