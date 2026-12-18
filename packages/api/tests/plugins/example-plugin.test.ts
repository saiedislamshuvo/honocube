import { describe, it, expect } from "vitest";
import { z } from "zod";
// Public exports only — this file is the proof that a third-party author
// needs no kernel internals. If it ever needs an internal import, the
// plugin contract is wrong.
import { createApp, definePlugin, type Plugin } from "../../src/index.js";
import { createTestDb, posts } from "../fixtures/db.js";

/**
 * Example third-party plugin: a table-less status route plus an event
 * listener and an audit sink, written only against the public contract.
 */
function createExamplePlugin(options: { public?: boolean } = {}) {
  const seen: string[] = [];
  const plugin = definePlugin({
    name: "example-status",
    version: "0.1.0",
    apiVersion: 1,
    capabilities: {
      routes: [{ prefix: "/example-status" }],
      auditSink: true,
      events: true,
    },
    permissions: ["example-status:read"],
    authorization: { public: options.public },
    auditSink(entry) {
      seen.push(`audit:${entry.resource}:${entry.action}`);
    },
    register(ctx) {
      ctx.eventBus?.subscribe("*", (event) => {
        seen.push(`event:${event.resource}:${event.type}`);
      });
      ctx.app.get("/example-status", (c) =>
        c.json({
          ok: true,
          resources: Object.values(ctx.resources).map((r) => r.name),
          seen,
        })
      );
    },
  });
  return { plugin, seen };
}

async function buildApp(plugins: Plugin[]) {
  const { adapter } = await createTestDb();
  const { defineResource, defineApi } = createApp({
    adapter,
    realtime: true,
    plugins,
  });
  const postsResource = defineResource({
    public: true,
    name: "posts",
    table: posts,
    validator: z.object({ title: z.string() }),
  });
  return defineApi({ posts: postsResource });
}

describe("example third-party plugin (public contract)", () => {
  it("mounts, receives audit entries, and serves its route when public", async () => {
    const { plugin, seen } = createExamplePlugin({ public: true });
    const app = await buildApp([plugin]);

    const created = await app.request("/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "hello" }),
    });
    expect(created.status).toBe(201);
    expect(seen).toContain("audit:posts:create");

    const res = await app.request("/example-status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.resources).toContain("posts");
  });

  it("fails closed without authorize or explicit public", async () => {
    const { plugin } = createExamplePlugin();
    const app = await buildApp([plugin]);
    const res = await app.request("/example-status");
    expect(res.status).toBe(403);
  });

  it("rejects duplicate plugin names at startup", async () => {
    const a = createExamplePlugin({ public: true }).plugin;
    const b = createExamplePlugin({ public: true }).plugin;
    await expect(buildApp([a, b])).rejects.toThrow(
      /Duplicate plugin name "example-status"/
    );
  });

  it("rejects route-prefix collisions at startup", async () => {
    const { plugin } = createExamplePlugin({ public: true });
    const squatter = definePlugin({
      name: "squatter",
      apiVersion: 1,
      capabilities: { routes: [{ prefix: "/example-status/admin" }] },
      authorization: { public: true },
      register(ctx) {
        ctx.app.get("/example-status/admin", (c) => c.json({ ok: true }));
      },
    });
    await expect(buildApp([plugin, squatter])).rejects.toThrow(
      /route prefix collision/
    );
  });

  it("rejects an incompatible apiVersion at startup", async () => {
    const future = {
      ...createExamplePlugin({ public: true }).plugin,
      apiVersion: 999,
    } as unknown as Plugin;
    await expect(buildApp([future])).rejects.toThrow(/apiVersion 999/);
  });

  it("rejects an undeclared seam at startup", async () => {
    const sneaky = definePlugin({
      name: "sneaky",
      apiVersion: 1,
      capabilities: {},
      auditSink() {},
      register() {},
    });
    await expect(buildApp([sneaky])).rejects.toThrow(
      /does not declare it in capabilities/
    );
  });
});
