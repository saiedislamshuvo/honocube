import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
/**
 * The auth port seam (RFC 0002 P3) — honocube ships no auth of its own.
 *
 * `AppConfig.auth`'s hooks are structural: any session mechanism (Better Auth,
 * Lucia, Passport, Clerk, a hand-rolled JWT) fills them. These tests pin the
 * contract itself rather than any one adapter — the kernel must accept a
 * plain `resolve` object and stamp the resolved actor onto audit entries.
 */
import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "@honocube/api";
import { createAuditPlugin } from "../src/plugin.js";
import { createMemoryAuditLogStore } from "../src/store.js";
import { createTestDb, posts } from "./fixtures.js";

const validator = z.object({
  title: z.string().optional(),
  content: z.string().optional(),
  price: z.number().optional(),
});

function writePost(resource: any, body: Record<string, unknown> = { title: "Authed post" }) {
  return resource.request("/", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer token",
    },
    body: JSON.stringify(body),
  });
}

describe("auth port seam (RFC 0002 P3)", () => {
  it("stamps the actor resolved by a hand-rolled auth.resolve onto audit entries", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();
    const resolve = vi.fn(async () => ({ id: "u_42", roles: ["admin"], tenantId: null }));

    const app = createApp({
      adapter,
      auth: { resolve },
      audit: { mode: "sync" },
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator,
      audit: true,
    });

    const res = await writePost(postsResource);
    expect(res.status).toBe(201);
    expect(resolve).toHaveBeenCalledTimes(1);

    const entries = await store.getEntries(SYSTEM_TENANT_SCOPE);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[entries.length - 1].actorId).toBe("u_42");
  });

  it("resolves no actor when auth.resolve returns null (unauthenticated)", async () => {
    const { adapter } = await createTestDb();
    const store = createMemoryAuditLogStore();

    const app = createApp({
      adapter,
      auth: { resolve: async () => null },
      audit: { mode: "sync" },
      plugins: [createAuditPlugin({ public: true, store, tenancy: { mode: "single" } })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator,
      audit: true,
    });

    const res = await writePost(postsResource);
    expect(res.status).toBe(201);

    const entries = await store.getEntries(SYSTEM_TENANT_SCOPE);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[entries.length - 1].actorId ?? null).toBeNull();
  });
});
