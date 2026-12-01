import { describe, it, expect, vi } from "vitest";
import { createApp, defineResource } from "@honocube/api";
import { createBetterAuthAdapter, type BetterAuthLike } from "../src/index.js";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createDrizzleAdapter } from "@honocube/api";
import { createAuditFeature } from "@honocube/audit";
import { createMemoryAuditLogStore } from "@honocube/audit";
import { z } from "zod";

const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});

function fakeAuth(session: { user: any; session?: any } | null): BetterAuthLike {
  return {
    api: {
      getSession: vi.fn(async () => session),
    },
  };
}

function fakeContext(headers: Record<string, string> = {}, appContext: any = {}) {
  return {
    req: { raw: { headers }, header: (n: string) => headers[n.toLowerCase()] },
    get: (k: string) => (k === "appContext" ? appContext : undefined),
  };
}

describe("createBetterAuthAdapter (Issue #258)", () => {
  it("resolves actors through Better Auth's getSession (~20-line mount)", async () => {
    const auth = fakeAuth({
      user: { id: "u_1", role: "admin", tenantId: "t1", email: "a@b.test" },
      session: { id: "sess_1" },
    });
    const adapter = createBetterAuthAdapter(auth, {
      getRoles: (u) => (u.role ? [String(u.role)] : []),
      getTenantId: (u) => u.tenantId ?? null,
    });

    const actor = await adapter.resolve(fakeContext({ authorization: "Bearer x" }));
    expect(actor).toMatchObject({ id: "u_1", tenantId: "t1" });
    expect(actor!.roles).toEqual(["admin"]);
    expect(auth.api.getSession).toHaveBeenCalledTimes(1);
  });

  it("returns null when Better Auth has no session", async () => {
    const adapter = createBetterAuthAdapter(fakeAuth(null));
    expect(await adapter.resolve(fakeContext())).toBeNull();
  });

  it("maps getRole from appContext", () => {
    const adapter = createBetterAuthAdapter(fakeAuth(null), {
      getRoles: (u) => (u.role ? [String(u.role)] : []),
    });
    expect(adapter.getRole({ user: { role: "editor" } })).toEqual(["editor"]);
  });

  it("fills the kernel auth surface: audit actor flows through auth.resolve", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`);
    const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });
    const auditStore = createMemoryAuditLogStore();
    const auth = fakeAuth({ user: { id: "u_42", role: "admin", tenantId: null } });

    const app = createApp({
      adapter,
      auth: createBetterAuthAdapter(auth) as any,
      audit: { mode: "sync" },
      features: [createAuditFeature({ store: auditStore })],
    });
    const postsResource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
      audit: true,
    });

    const res = await postsResource.request("/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer token",
      },
      body: JSON.stringify({ title: "Authed post" }),
    });
    expect(res.status).toBe(201);
    const entries = await auditStore.getEntries();
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[entries.length - 1].actorId).toBe("u_42");
  });
});
