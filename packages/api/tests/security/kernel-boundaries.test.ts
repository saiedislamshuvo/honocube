import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Kernel boundary lint (RFC 0002 §6, RFC 0003 Phase 6.3). These rules keep
 * the kernel a kernel — violations are exactly the failures the Phase 1–3
 * extractions cleaned up. If one of these fails, the PR is re-introducing a
 * boundary breach.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const read = (p: string) => readFileSync(join(repoRoot, p), "utf8");
const readJson = (p: string) => JSON.parse(read(p));

describe("kernel boundaries (RFC 0002 §6)", () => {
  it("contracts is dependency-free (types + pure functions only)", () => {
    const pkg = readJson("packages/contracts/package.json");
    expect(pkg.dependencies ?? {}).toEqual({});
  });

  it("api's only runtime dependency is contracts — peers stay peers", () => {
    const pkg = readJson("packages/api/package.json");
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(["@honocube/contracts"]);
    expect(Object.keys(pkg.peerDependencies ?? {}).sort()).toEqual(
      ["drizzle-orm", "hono", "zod"].sort()
    );
  });

  it("kernel has no persistence config (P1: zero schema)", () => {
    const factory = read("packages/api/src/core/factory.ts");
    const types = read("packages/api/src/types.ts");
    for (const src of [factory, types]) {
      // No table-shaped config for feature persistence. (ResourceConfig.table
      // and FTS/aggregation targets are consumer domain tables — allowed.)
      expect(src).not.toMatch(/audit\?\.table/);
      expect(src).not.toMatch(/outbox\?\.table/);
      expect(src).not.toMatch(/deliveryTable/);
      expect(src).not.toMatch(/customFieldsStore/);
      expect(src).not.toMatch(/(audit|outbox|delivery|notification|importJob|mediaAsset|customField)Table\?:/);
    }
  });

  it("kernel imports no vendor SDKs (P3: everything is a port)", () => {
    const factory = read("packages/api/src/core/factory.ts");
    const types = read("packages/api/src/types.ts");
    for (const src of [factory, types]) {
      expect(src).not.toMatch(/from ["'](node:|pg|mysql2|better-auth|resend|@aws-sdk|stripe)/);
      expect(src).not.toMatch(/require\(["'](node:|pg|mysql2|better-auth|resend)/);
    }
  });

  it("factory keeps only seams and resource routes — no module admin routes", () => {
    const factory = read("packages/api/src/core/factory.ts");
    // The Phase 3 module routes moved to features; these must not return.
    for (const route of [
      '"/notifications"',
      '"/notification-rules"',
      '"/custom-fields"',
      '"/automations"',
      '"/audit-logs"',
      '"/currencies"',
      '"/domains"',
      '"/impersonate"',
    ]) {
      expect(factory, `module route ${route} must not be kernel-resident`).not.toContain(
        `api.get(${route}`
      );
      expect(factory, `module route ${route} must not be kernel-resident`).not.toContain(
        `api.post(${route}`
      );
    }
    // The thin import delegation is allowed (RFC 0003 Phase 3.7).
    expect(factory + read("packages/api/src/kernel/import.ts")).toContain("/import/execute");
  });
});
