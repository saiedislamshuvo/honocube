import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";

const organizations = sqliteTable("organizations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title"),
  organizationId: text("organization_id"),
});

it("rejects an explicit foreign tenant without turning it into the caller's tenant", async () => {
  const { adapter } = await createTestDb();
  await adapter.execute((await import("drizzle-orm")).sql`CREATE TABLE organizations (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, organization_id TEXT)`);
  const app = createApp({
    adapter,
    tenancy: { resolve: (_c: any, context: any) => context.orgId },
    getContext: () => ({ orgId: "org-b" }),
  });
  const resource = app.defineResource({ public: true, name: "organizations",
    table: organizations,
    // Resource-specific single-tenant column definitions are supported here.
    validator: z.object({ title: z.string(), organizationId: z.string().optional() }),
    tenancy: { field: "organizationId" },
  });
  const foreign = await resource.request("/", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Foreign write", organizationId: "org-a" }),
  });
  expect(foreign.status).toBe(403);
  expect((await foreign.json()).error.code).toBe("TENANT_ACCESS_DENIED");
  expect(await adapter.count(organizations)).toBe(0);

  const correct = await resource.request("/", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Owned write", organizationId: "org-b" }),
  });
  expect(correct.status).toBe(201);
  expect(((await correct.json()) as any).data.organizationId).toBe("org-b");
});

describe("Membership creation (#371)", () => {
  it("stamps only absent tenant fields for a member, preserving specified member id", async () => {
    const { adapter } = await createTestDb();
    const resource = createApp({
      adapter,
      tenancy: { resolve: () => ["org_a", "org_b"] },
    }).defineResource({ public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string(), tenantId: z.string().optional() }),
    });
    const res = await resource.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Allowed other member", tenantId: "org_b" }),
    });
    expect(res.status).toBe(201);
  });
});
