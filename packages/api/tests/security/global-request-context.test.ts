import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

describe("Global route request context (issue #284)", () => {
  it("applies app middleware to docs and spec routes", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      middleware: [
        async (c, next) => {
          if (c.req.header("X-API-Key") !== "secret-123") {
            return c.json({ error: "Unauthorized" }, 401);
          }
          await next();
        },
      ],
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });
    const api = app.defineApi({ posts: resource }, {
      docs: { public: true, path: "/docs", specPath: "/openapi.json", title: "Test API" },
    });

    // Unauthenticated schema discovery is rejected.
    expect((await api.request("/openapi.json")).status).toBe(401);
    expect((await api.request("/docs")).status).toBe(401);

    // Authenticated schema discovery works.
    expect((await api.request("/openapi.json", { headers: { "X-API-Key": "secret-123" } })).status).toBe(200);
    expect((await api.request("/docs", { headers: { "X-API-Key": "secret-123" } })).status).toBe(200);

    // Resource behavior is unchanged (its own middleware still runs).
    expect((await api.request("/posts", { method: "GET" })).status).toBe(401);
    expect((await api.request("/posts", { method: "GET", headers: { "X-API-Key": "secret-123" } })).status).toBe(200);
  });

  it("gives plugin authorize hooks the resolved app context", async () => {
    const { adapter } = await createTestDb();
    let receivedAppContext: any = null;

    const plugin = {
      name: "test-plugin",
      apiVersion: 1,
      capabilities: { routes: [{ prefix: "/admin/thing" }] },
      authorization: { public: true },
      register(ctx: any) {
        ctx.app.get("/admin/thing", async (c: any) => {
          receivedAppContext = c.get?.("appContext");
          return c.json({ ok: true });
        });
      },
    };

    const app = createApp({
      adapter,
      getContext: () => ({ userId: 42, role: "admin" }),
      plugins: [plugin as any],
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });
    const api = app.defineApi({ posts: resource });

    const res = await api.request("/admin/thing");
    expect(res.status).toBe(200);
    expect(receivedAppContext).toMatchObject({ userId: 42, role: "admin" });
  });

  it("runs app middleware and context before plugin routes", async () => {
    const { adapter } = await createTestDb();
    let contextAtGuard: any = null;

    const plugin = {
      name: "guarded-plugin",
      apiVersion: 1,
      capabilities: { routes: [{ prefix: "/admin/guarded" }] },
      authorization: { public: true },
      options: undefined as any,
      register(ctx: any) {
        ctx.app.get("/admin/guarded", async (c: any) => {
          contextAtGuard = c.get?.("appContext");
          return c.json({ ok: true });
        });
      },
    };

    const app = createApp({
      adapter,
      getContext: () => ({ userId: 7 }),
      middleware: [
        async (c, next) => {
          if (c.req.header("X-Admin") !== "yes") {
            return c.json({ error: "Unauthorized" }, 401);
          }
          await next();
        },
      ],
      plugins: [plugin as any],
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });
    const api = app.defineApi({ posts: resource });

    // Middleware rejects before the plugin handler runs.
    expect((await api.request("/admin/guarded")).status).toBe(401);
    expect(contextAtGuard).toBeNull();

    // Middleware passes; the plugin sees the resolved context.
    expect((await api.request("/admin/guarded", { headers: { "X-Admin": "yes" } })).status).toBe(200);
    expect(contextAtGuard).toMatchObject({ userId: 7 });
  });
});
