import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { generateOpenApiSpec } from "../../src/utils/openapi.js";
import {
  RESOURCE_METHOD_REGISTRY,
  resolveResourceMethods,
  enabledOperations,
  openApiPathFor,
  type ResourceMethodName,
} from "../../src/kernel/method-registry.js";
import { createTestDb, posts } from "../fixtures/db.js";

/**
 * Contract test (issue #382): mounted routes == OpenAPI paths == typed
 * ResourceSchema operations, all derived from the method registry.
 * Conditional routes (events/sync-downstream/slug) are excluded here by
 * configuring no eventBus, no tenancy hierarchy, and no slugs.
 */

const validator = z.object({ title: z.string(), price: z.number().optional() });

function mountedOps(resource: any): string[] {
  return resource.routes
    .filter((r: any) => r.method !== "ALL" && !r.path.includes("*"))
    .map((r: any) => `${r.method} ${r.path}`)
    .sort();
}

function openApiOps(resource: any): string[] {
  const spec = generateOpenApiSpec({ posts: resource });
  const ops: string[] = [];
  for (const [path, verbs] of Object.entries<any>(spec.paths)) {
    for (const verb of Object.keys(verbs)) {
      // Normalize /posts/{id} -> /:id to compare with mounted routes.
      const rel = path.replace(/^\/posts/, "") || "/";
      ops.push(`${verb.toUpperCase()} ${rel.replace(/\{(\w+)\}/g, ":$1")}`);
    }
  }
  return ops.sort();
}

function registryOps(methods: ResourceMethodName[] | undefined, config: any): string[] {
  return enabledOperations(resolveResourceMethods(methods), config)
    .map((op) => `${op.httpMethod} ${op.path}`)
    .sort();
}

describe("method registry contract (issue #382)", () => {
  it("minimal resource mounts exactly the default 5 + documented PUT alias", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ name: "posts", table: posts, validator });

    const expected = registryOps(undefined, {});
    expect(mountedOps(resource)).toEqual(expected);
    expect(openApiOps(resource)).toEqual(expected);
    // 5 default operations + PUT alias exception, nothing else.
    expect(expected).toHaveLength(6);
    expect(expected).not.toContain("POST /:id/toggle/:field");
    expect(expected).not.toContain("GET /aggregate");
  });

  it("fully-loaded resource: mounted == OpenAPI == registry", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const methods: ResourceMethodName[] = [
      "list", "detail", "create", "update", "delete",
      "batch-update", "batch-delete", "toggle", "batch-toggle",
      "aggregate", "import-preview", "import-execute", "import-template",
    ];
    const config = { import: { lookupBy: "title" }, aggregate: { enabled: true } };
    const resource = app.defineResource({
      name: "posts", table: posts, validator, methods, ...config,
    } as any);

    const expected = registryOps(methods, config);
    expect(mountedOps(resource)).toEqual(expected);
    expect(openApiOps(resource)).toEqual(expected);
  });

  it("config presence alone mounts nothing (aggregate/import-template/toggle)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts", table: posts, validator,
      aggregate: { enabled: true },
      import: { lookupBy: "title" },
    } as any);
    const ops = mountedOps(resource);
    expect(ops).not.toContain("GET /aggregate");
    expect(ops).not.toContain("GET /stats");
    expect(ops).not.toContain("GET /import/template");
    expect(ops).not.toContain("POST /:id/toggle/:field");
    expect(ops).not.toContain("POST /batch-toggle");
  });

  it("aggregate { enabled: false } mounts nothing even when opted in", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts", table: posts, validator,
      methods: ["list", "aggregate"], aggregate: { enabled: false },
    } as any);
    expect(mountedOps(resource)).not.toContain("GET /aggregate");
    expect(openApiOps(resource)).not.toContain("GET /aggregate");
  });

  it("unknown method names fail fast", () => {
    expect(() => resolveResourceMethods(["list", "toggel"])).toThrow(/Unknown resource method/);
    // Conditional routes are not selectable via methods.
    expect(() => resolveResourceMethods(["events"])).toThrow(/Unknown resource method/);
  });

  it("typed ResourceSchema operations match the registry (non-conditional)", () => {
    const typesSource = readFileSync(new URL("../../src/types.ts", import.meta.url), "utf8");
    const schemaBlock = typesSource.slice(
      typesSource.indexOf("export type ResourceSchema"),
      typesSource.indexOf("export type ResourceApp<")
    );
    const typedOps = new Set<string>();
    let currentPath = "";
    for (const line of schemaBlock.split("\n")) {
      const pathMatch = line.match(/^\s{2}"([^"]+)": \{/);
      if (pathMatch) currentPath = pathMatch[1]!;
      const verbMatch = line.match(/^\s{4}\$(get|post|patch|put|delete): \{/);
      if (verbMatch) typedOps.add(`${verbMatch[1]!.toUpperCase()} ${currentPath}`);
    }
    const registryTyped = RESOURCE_METHOD_REGISTRY
      .filter((op) => op.gating !== "conditional")
      .map((op) => `${op.httpMethod} ${op.path}`)
      .sort();
    expect([...typedOps].sort()).toEqual(registryTyped);
    // Registry OpenAPI paths are well-formed for every entry.
    for (const op of RESOURCE_METHOD_REGISTRY) {
      expect(openApiPathFor(op)).not.toContain(":");
    }
  });
});
