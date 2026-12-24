import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Plugin UI split boundaries (Phase 5):
 * - @honocube/app hard-depends on no plugin (core/ui only) and its
 *   source imports no plugin package;
 * - each plugin ships screens behind its own ./ui subpath with the UI
 *   peers optional, so the API entry stays server-only;
 * - plugin API entries (src outside src/ui) import no React/UI.
 */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesRoot = resolve(packageRoot, "..");

const PLUGINS = [
  "audit",
  "webhooks",
  "automation",
  "notifications",
  "email",
  "domains",
  "media",
  "metadata",
  "import",
] as const;

const PLUGIN_PACKAGES = [
  ...PLUGINS.map((p) => `@honocube/${p}`),
  "@honocube/pack-erp",
  "@honocube/ui-extras",
  "@honocube/currency",
  "@honocube/jobs",
];

function manifest(pkg: string) {
  return JSON.parse(readFileSync(join(packagesRoot, pkg, "package.json"), "utf8"));
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gm)].map(
    (m) => m[1]
  );
}

describe("plugin UI split dependency boundaries", () => {
  it("app declares no plugin dependency", () => {
    const deps = Object.keys(manifest("app").dependencies ?? {});
    for (const plugin of PLUGIN_PACKAGES) {
      expect(deps).not.toContain(plugin);
    }
    expect(deps).toEqual(
      expect.arrayContaining(["@honocube/core", "@honocube/ui"])
    );
  });

  it("app source imports only core/ui (no plugin packages)", () => {
    for (const file of sourceFiles(join(packageRoot, "src"))) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith("@honocube/")) {
          expect(["@honocube/core", "@honocube/ui"]).toContain(spec);
        }
      }
    }
  });

  it("each plugin exposes ./ui with optional UI peers", () => {
    for (const plugin of PLUGINS) {
      const m = manifest(plugin);
      expect(m.exports["./ui"], `${plugin} ./ui export`).toMatchObject({
        types: "./dist/ui/index.d.ts",
        import: "./dist/ui/index.js",
      });
      for (const peer of ["react", "@honocube/core", "@honocube/ui", "lucide-react"]) {
        expect(m.peerDependencies?.[peer], `${plugin} peer ${peer}`).toBeTruthy();
        expect(
          m.peerDependenciesMeta?.[peer]?.optional,
          `${plugin} peer ${peer} optional`
        ).toBe(true);
      }
      // UI is a separate import: the API entry must not re-export it.
      const entry = readFileSync(join(packagesRoot, plugin, "src/index.ts"), "utf8");
      expect(entry).not.toMatch(/from\s+"\.\/ui\//);
    }
  });

  it("plugin API code imports no React or UI packages", () => {
    for (const plugin of PLUGINS) {
      const srcDir = join(packagesRoot, plugin, "src");
      const apiFiles = sourceFiles(srcDir).filter(
        (f) => !f.includes(`${join("src", "ui")}/`)
      );
      for (const file of apiFiles) {
        for (const spec of importsOf(file)) {
          expect(
            ["react", "react-dom", "@honocube/ui", "@honocube/core", "lucide-react"],
            `${file} imports ${spec}`
          ).not.toContain(spec);
        }
      }
    }
  });

  it("charts/scanner fields live in ui-extras, not app/core", () => {
    for (const pkg of ["app", "core"]) {
      for (const file of sourceFiles(join(packagesRoot, pkg, "src"))) {
        for (const spec of importsOf(file)) {
          expect(spec).not.toBe("@honocube/ui-extras");
        }
      }
    }
    const extras = readFileSync(join(packagesRoot, "ui-extras/src/index.ts"), "utf8");
    expect(extras).toContain("AnalyticsChartCard");
    expect(extras).toContain("scannerFieldRenderers");
  });
});
