import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canUseMethod, collectionEndpoint, writePayload } from "@honocube/core";
import { posts } from "../src/honocube.js";
import { ReferenceApp } from "../src/App.js";

/**
 * Smoke + contract for the runnable frontend reference. Requires the
 * workspace packages to be built first (`yarn turbo run build`, or
 * turbo's test pipeline which builds dependencies).
 */
const exampleRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("frontend config contract (separate from the backend definition)", () => {
  it("points at the example backend's actual route", () => {
    expect(collectionEndpoint(posts)).toBe("/posts");
  });

  it("mirrors mounted methods and default-hides ungranted ones", () => {
    expect(canUseMethod(posts, "list")).toBe(true);
    expect(canUseMethod(posts, "create")).toBe(true);
    // Mounted and granted: the table shows the aggregate summary.
    expect(canUseMethod(posts, "aggregate")).toBe(true);
    // Not mounted at all:
    expect(canUseMethod(posts, "import")).toBe(false);
  });

  it("never writes kernel-managed fields", () => {
    const payload = writePayload(
      posts,
      { id: 7, title: "Hello", content: "Body" },
      { mode: "update" }
    );
    expect(payload).toEqual({ title: "Hello", content: "Body" });
  });
});

describe("reference app renders through AppProvider's QueryClient", () => {
  it("renders the dashboard route", () => {
    const html = renderToString(
      <ReferenceApp apiBaseUrl="http://localhost:3000" initialPathname="/" />
    );
    expect(html).toContain("Honocube Reference");
    expect(html).toContain("Posts");
    expect(html).toContain('data-route-type="home"');
  });

  it("renders the posts list route (hooks have a QueryClient)", () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ success: true, data: [{ id: 1, title: "Hello", content: "Body", version: 1 }] }),
        { headers: { "content-type": "application/json" } }
      )
    );
    const html = renderToString(
      <ReferenceApp
        apiBaseUrl="http://localhost:3000"
        initialPathname="/posts"
        fetch={fetchMock as unknown as typeof fetch}
      />
    );
    expect(html).toContain('data-route-type="list"');
  });
});

describe("example builds", () => {
  it(
    "vite build produces index.html and a JS bundle (CSS import resolves)",
    async () => {
      const { build } = await import("vite");
      const outDir = mkdtempSync(join(tmpdir(), "honocube-frontend-example-"));
      await build({ root: exampleRoot, logLevel: "silent", build: { outDir, emptyOutDir: true } });
      expect(existsSync(join(outDir, "index.html"))).toBe(true);
      const assets = readdirSync(join(outDir, "assets"));
      expect(assets.some((name) => name.endsWith(".js"))).toBe(true);
      const cssAsset = assets.find((name) => name.endsWith(".css"));
      expect(cssAsset, "shipped tokens stylesheet bundled").toBeTruthy();
      const css = readFileSync(join(outDir, "assets", cssAsset!), "utf8");
      expect(css).toContain("--background:");
    },
    120_000
  );
});
