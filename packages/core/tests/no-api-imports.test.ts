import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Layering guard (RFC 0003 Phase 2.2 exit criteria): `@honocube/core` is the
 * pure headless data layer — it must never import `@honocube/api` runtime.
 * Shared names come from `@honocube/contracts`; server runtime belongs to
 * `@honocube/api` and is imported by consumers directly.
 */

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("core layering: zero @honocube/api imports (Issue #232)", () => {
  it("has no import or export of @honocube/api anywhere in src/", () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    const offenders: string[] = [];

    for (const file of walkTsFiles(srcDir)) {
      const text = readFileSync(file, "utf8");
      const importOrExport = /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s+["']@honocube\/api["']/;
      if (importOrExport.test(text)) {
        offenders.push(file.replace(/\\/g, "/"));
      }
    }

    expect(
      offenders,
      `@honocube/core must not import @honocube/api (use @honocube/contracts for shared names):\n${offenders.join("\n")}`
    ).toEqual([]);
  });
});
