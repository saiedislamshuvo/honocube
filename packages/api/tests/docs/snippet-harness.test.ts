import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";

/**
 * Docs anti-rot harness (examples/docs chunk): every @honocube/*
 * import named in the docs must exist, every JSON fence must
 * parse, every bash fence must pass `bash -n`, and the SQL fences
 * in packages/api/README.md must execute against libSQL.
 *
 * Scope: apps/docs/docs/** (md/mdx), apps/docs/static/llm.txt,
 * the homepage (apps/docs/src/pages/index.tsx), root README,
 * packages/api/README.md, examples/**\/*.md.
 *
 * Tier note: this is the import tier, not a typecheck tier. Most
 * doc snippets are excerpts with deliberately undefined identifiers
 * (db, schema, adapter, usersResource…), so typechecking them
 * would need a huge stub allowlist that rots faster than the docs.
 * Executable coverage lives where snippets are complete:
 * quickstart.test.ts (installation + api README + tenancy guide),
 * the examples' own tests/typecheck, and the README SQL below.
 * Illustrative SQL in guides (pagination/performance, with :named
 * placeholders) is not executed; README SQL is the contract.
 *
 * Allowlist (bare @honocube/<name> mentions that are not packages):
 * - @honocube/theme-shadcn, @honocube/theme-dense: planned theme
 *   packages, explicitly described as planned in
 *   guides/theme-contract.md (RFC 0001 §3). Remove from this list
 *   when they ship (the package map will then cover them).
 * - @honocube/custom-fields: removed package, named only in the
 *   metadata guide's migration note (folded into @honocube/metadata).
 */
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");

const BARE_MENTION_ALLOWLIST = new Set([
  "@honocube/theme-shadcn",
  "@honocube/theme-dense",
  "@honocube/custom-fields",
]);

function walk(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "node_modules" || entry === "build" || entry === "dist") continue;
      out.push(...walk(path, extensions));
    } else if (extensions.some((ext) => entry.endsWith(ext))) {
      out.push(path);
    }
  }
  return out;
}

function docFiles(): string[] {
  return [
    ...walk(join(repoRoot, "apps/docs/docs"), [".md", ".mdx"]),
    join(repoRoot, "apps/docs/static/llm.txt"),
    join(repoRoot, "apps/docs/src/pages/index.tsx"),
    join(repoRoot, "README.md"),
    join(repoRoot, "packages/api/README.md"),
    ...walk(join(repoRoot, "examples"), [".md"]),
  ].sort();
}

// ---------------------------------------------------------------------------
// Package export resolution from source (no build required; dist
// d.ts would go stale in exactly the way this harness exists to catch).
// ---------------------------------------------------------------------------

interface PackageInfo {
  name: string;
  dir: string;
  exportsField: Record<string, unknown> | undefined;
}

function packageMap(): Map<string, PackageInfo> {
  const map = new Map<string, PackageInfo>();
  for (const base of ["packages", "examples"]) {
    const baseDir = join(repoRoot, base);
    if (!existsSync(baseDir)) continue;
    for (const entry of readdirSync(baseDir)) {
      const manifest = join(baseDir, entry, "package.json");
      if (!existsSync(manifest)) continue;
      const json = JSON.parse(readFileSync(manifest, "utf8"));
      if (typeof json.name === "string" && json.name.startsWith("@honocube/")) {
        map.set(json.name, {
          name: json.name,
          dir: join(baseDir, entry),
          exportsField: json.exports,
        });
      }
    }
  }
  return map;
}

const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function resolveRelative(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

const exportCache = new Map<string, Set<string>>();

/** Exported names of a TS module, following re-exports recursively. */
function moduleExports(file: string, packages: Map<string, PackageInfo>): Set<string> {
  const cached = exportCache.get(file);
  if (cached) return cached;
  const names = new Set<string>();
  exportCache.set(file, names); // cycle guard: fill in place
  const source = stripComments(readFileSync(file, "utf8"));

  // export * from "./x.js" / export type * from "./x.js"
  for (const m of source.matchAll(/export\s+(?:type\s+)?\*\s+from\s+["']([^"']+)["']/g)) {
    const target = m[1].startsWith(".")
      ? resolveRelative(file, m[1])
      : packageEntry(m[1], packages);
    if (target) for (const name of moduleExports(target, packages)) names.add(name);
  }
  // export { a, b as c, type D } from "..." / export { a, b };
  for (const m of source.matchAll(
    /export\s+(?:type\s+)?\{([^}]*)\}(?:\s+from\s+["']([^"']+)["'])?/g
  )) {
    for (const part of m[1].split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const alias = cleaned.split(/\s+as\s+/);
      names.add((alias[1] ?? alias[0]).trim());
    }
  }
  // export interface/type/function/class/const/let/var/enum NAME
  for (const m of source.matchAll(
    /export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:interface|type|function|class|const|let|var|enum)\s+([A-Za-z_$][\w$]*)/g
  )) {
    names.add(m[1]);
  }
  if (/export\s+default\b/.test(source)) names.add("default");
  return names;
}

/** Source entry file for a @honocube/* specifier (incl. subpaths). */
function packageEntry(specifier: string, packages: Map<string, PackageInfo>): string | null {
  const parts = specifier.split("/");
  const name = parts.slice(0, 2).join("/");
  const pkg = packages.get(name);
  if (!pkg) return null;
  const subpath = parts.length > 2 ? `./${parts.slice(2).join("/")}` : ".";
  if (subpath === ".") {
    const index = join(pkg.dir, "src/index.ts");
    return existsSync(index) ? index : null;
  }
  const declared = pkg.exportsField?.[subpath] as
    | { types?: string; import?: string; default?: string }
    | string
    | undefined;
  const target =
    typeof declared === "string" ? declared : declared?.types ?? declared?.import;
  if (!target) return null;
  // Map dist/*.d.ts (or dist/*.js) back to the source file.
  const sourceGuess = join(
    pkg.dir,
    target.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts").replace(/\.js$/, ".ts")
  );
  return existsSync(sourceGuess) ? sourceGuess : null;
}

// ---------------------------------------------------------------------------
// Snippet extraction
// ---------------------------------------------------------------------------

function fences(content: string, languages: string[]): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(/```([A-Za-z0-9_-]*)\n([\s\S]*?)```/g)) {
    if (languages.includes(m[1])) out.push(m[2]);
  }
  return out;
}

interface HonocubeImport {
  specifier: string;
  names: string[];
}

function honocubeImports(content: string): HonocubeImport[] {
  const out: HonocubeImport[] = [];
  const pattern =
    /(?:import|export)\s+(?:type\s+)?(?:\{([^}]*)\}|\*\s+as\s+[\w$]+|([\w$]+)(?:\s*,\s*\{([^}]*)\})?)\s+from\s+["'](@honocube\/[^"']+)["']|import\s*\(\s*["'](@honocube\/[^"']+)["']\s*\)/g;
  for (const m of content.matchAll(pattern)) {
    const specifier = m[4] ?? m[5];
    const names: string[] = [];
    if (m[2]) names.push("default");
    for (const group of [m[1], m[3]]) {
      if (!group) continue;
      for (const part of group.split(",")) {
        const cleaned = part.trim().replace(/^type\s+/, "");
        if (cleaned) names.push(cleaned.split(/\s+as\s+/)[0].trim());
      }
    }
    out.push({ specifier, names });
  }
  return out;
}

const rel = (file: string) => file.slice(repoRoot.length + 1);

describe("docs snippet harness", () => {
  const packages = packageMap();
  const files = docFiles();

  it("finds the doc corpus and package map", () => {
    expect(files.length).toBeGreaterThan(25);
    expect(packages.has("@honocube/api")).toBe(true);
    expect(packages.has("@honocube/app")).toBe(true);
  });

  it("every @honocube/* import in docs exists in the package source", () => {
    const failures: string[] = [];
    let checked = 0;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const imp of honocubeImports(content)) {
        checked++;
        const entry = packageEntry(imp.specifier, packages);
        if (!entry) {
          failures.push(`${rel(file)}: cannot resolve "${imp.specifier}" to a package source entry`);
          continue;
        }
        const exported = moduleExports(entry, packages);
        for (const name of imp.names) {
          if (!exported.has(name)) {
            failures.push(`${rel(file)}: "${name}" is not exported by ${imp.specifier}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(failures).toEqual([]);
  });

  it("every bare @honocube/<name> mention is a real package (or allowlisted)", () => {
    const failures: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const m of content.matchAll(/@honocube\/[a-z0-9-]+/g)) {
        if (!packages.has(m[0]) && !BARE_MENTION_ALLOWLIST.has(m[0])) {
          failures.push(`${rel(file)}: mentions ${m[0]}, which is not a package in this repo`);
        }
      }
    }
    expect([...new Set(failures)]).toEqual([]);
  });

  it("every JSON fence parses", () => {
    const failures: string[] = [];
    let checked = 0;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      fences(content, ["json"]).forEach((fence, i) => {
        checked++;
        try {
          JSON.parse(fence);
        } catch (err) {
          failures.push(`${rel(file)} json fence #${i}: ${(err as Error).message}`);
        }
      });
    }
    expect(checked).toBeGreaterThan(10);
    expect(failures).toEqual([]);
  });

  it("every bash/sh fence passes bash -n", () => {
    const failures: string[] = [];
    let checked = 0;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      fences(content, ["bash", "sh"]).forEach((fence, i) => {
        checked++;
        const result = spawnSync("bash", ["-n"], { input: fence, encoding: "utf8" });
        if (result.error) throw result.error;
        if (result.status !== 0) {
          failures.push(`${rel(file)} bash fence #${i}: ${result.stderr.trim()}`);
        }
      });
    }
    expect(checked).toBeGreaterThan(10);
    expect(failures).toEqual([]);
  });

  it("packages/api/README.md SQL fences execute against libSQL", async () => {
    const readme = readFileSync(join(repoRoot, "packages/api/README.md"), "utf8");
    const sqlFences = fences(readme, ["sql"]);
    // Guard against the fences silently disappearing.
    expect(sqlFences.length).toBeGreaterThanOrEqual(4);

    const client = createClient({ url: ":memory:" });
    // Fixture for the naming-series seed example (SELECT ... FROM invoices).
    await client.execute("CREATE TABLE invoices (code TEXT)");
    await client.execute("INSERT INTO invoices (code) VALUES ('INV-1041')");

    for (const [index, fence] of sqlFences.entries()) {
      const statements = fence
        .replace(/--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const statement of statements) {
        // Reference DML uses ? placeholders; bind type-flexible
        // dummies (SQLite is typeless; comparisons just miss).
        const params = Array.from({ length: (statement.match(/\?/g) ?? []).length }, (_, i) =>
          i % 3 === 2 ? 9999999999999 : `example-${i}`
        );
        try {
          await client.execute({ sql: statement, args: params });
        } catch (err) {
          throw new Error(
            `README SQL fence #${index} failed: ${(err as Error).message}\n---\n${statement}`
          );
        }
      }
    }

    // The DDL fences really created the opt-in tables.
    const tables = (
      await client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
      )
    ).rows.map((r) => String(r.name));
    expect(tables).toContain("honocube_write_guard");
    expect(tables).toContain("honocube_naming_counter");
    expect(tables).toContain("honocube_idempotency");
  });
});
