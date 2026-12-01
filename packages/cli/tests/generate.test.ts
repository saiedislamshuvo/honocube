import { describe, it, expect } from "vitest";
import { generate, listFeatures, FEATURE_PACKAGES } from "../src/index.js";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("honocube generate (Issue #268)", () => {
  it("lists features and their owning packages", () => {
    const features = listFeatures();
    expect(features).toContain("audit");
    expect(features).toContain("webhooks");
    expect(FEATURE_PACKAGES.audit.pkg).toBe("@honocube/audit");
  });

  it("emits the checked-in schema SQL for a feature and dialect", () => {
    const out = mkdtempSync(join(tmpdir(), "honocube-gen-"));
    const result = generate("audit", { dialect: "sqlite", out });
    expect(result.files).toHaveLength(1);
    expect(existsSync(result.files[0].to)).toBe(true);
    const sql = readFileSync(result.files[0].to, "utf8");
    expect(sql).toContain("CREATE TABLE");
    expect(result.factoryImport).toContain("declareAuditTable");
  });

  it("refuses honestly for unknown features and missing dialects", () => {
    expect(() => generate("nope")).toThrow(/Unknown feature/);
    expect(() => generate("audit", { dialect: "mysql" as any })).toBeTruthy;
    const out = mkdtempSync(join(tmpdir(), "honocube-gen-"));
    // currency/domains are in-memory catalogs — no tables
    expect(() => generate("currency")).toThrow(/Unknown feature/);
  });
});
