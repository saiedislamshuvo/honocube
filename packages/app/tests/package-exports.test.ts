import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const requirePackage = createRequire(import.meta.url);

describe("packaged application dependency boundaries (#363)", () => {
  it("declares the domain pack required by its public exports", async () => {
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    expect(manifest.dependencies?.["@honocube/pack-erp"]).toBe("*");

    expect(existsSync(resolve(packageRoot, "dist/index.js"))).toBe(true);
    expect(existsSync(resolve(packageRoot, "node_modules/@honocube/pack-erp"))).toBe(false);
    await expect(import(pathToFileURL(resolve(packageRoot, "dist/index.js")).href)).resolves.toMatchObject({
      PrintDocument: expect.anything(),
    });
  }, 30_000);
});
