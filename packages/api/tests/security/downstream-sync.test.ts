import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

const schema = z.object({
  title: z.string(),
  slug: z.string().optional(),
  content: z.string().optional(),
});

describe("Downstream synchronization safety (issue #330)", () => {
  it("refuses to sync to arbitrary targets without an authoritative subsidiary resolver", async () => {
    const { adapter } = await createTestDb();
    let tenant = "parent";
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => tenant,
        hierarchy: {
          getParentId: () => "parent",
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "categories",
      table: posts,
      validator: schema,
    });
    const res = await resource.request("/sync-downstream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetTenantIds: ["victim-tenant"] }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("DOWNSTREAM_SYNC_UNAUTHORIZED");
    const rows = await adapter.findMany(posts, { where: () => undefined });
    expect(rows.filter((r: any) => r.tenantId === "victim-tenant")).toHaveLength(0);
  });

  it("syncs valid subsidiaries and overwrites using the actual integer id", async () => {
    // Build a nested hierarchy for master-data copying.
    const { adapter } = await createTestDb();
    let tenant = "parent";
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => tenant,
        hierarchy: {
          getSubsidiaryIds: (tid) => tid === "parent" ? ["sub-1", "sub-2"] : [],
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "categories",
      table: posts,
      validator: schema,
    });

    const seedParent = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Electronics", slug: "electronics" }),
    });
    expect(seedParent.status).toBe(201);
    const parent: any = await seedParent.json();

    const res = await resource.request("/sync-downstream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recordIds: [parent.data.id],
        targetTenantIds: ["sub-1"],
        strategy: "overwrite",
      }),
    });
    expect(res.status).toBe(200);
    const resBody: any = await res.json();
    expect(resBody.created).toBe(1);
    const childPosts: any[] = await adapter.findMany(posts, {
      where: (cols, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(childPosts).toHaveLength(1);
    expect(childPosts[0].slug).toBe("electronics");

    // Change parent title and repeat overwrite. This must match id (scalar)
    // rather than pass an SQL predicate object as the adapter's id parameter.
    tenant = "parent";
    const updateParent = await resource.request(`/${parent.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Consumer Electronics" }),
    });
    expect(updateParent.status).toBe(200);
    const overwrite = await resource.request("/sync-downstream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recordIds: [parent.data.id],
        targetTenantIds: ["sub-1"],
        strategy: "overwrite",
      }),
    });
    expect(overwrite.status).toBe(200);
    expect((await overwrite.json()).updated).toBe(1);
    const childrenAfter: any[] = await adapter.findMany(posts, {
      where: (cols, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(childrenAfter).toHaveLength(1);
    expect(childrenAfter[0].title).toBe("Consumer Electronics");
  });

  it("does not copy fields the caller is not allowed to read", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: {
          getSubsidiaryIds: () => ["sub-1"],
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "categories",
      table: posts,
      validator: schema,
      fields: {
        content: { read: false },
      },
    });

    const parent: any = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Classified", slug: "classified", content: "very-secret" }),
    });
    expect(parent.status).toBe(201);
    const res = await resource.request("/sync-downstream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetTenantIds: ["sub-1"] }),
    });
    expect(res.status).toBe(200);
    const copied: any[] = await adapter.findMany(posts, {
      where: (cols, { eq }: any) => eq(cols.tenantId, "sub-1"),
    });
    expect(copied).toHaveLength(1);
    expect(copied[0].content).toBeNull();
    expect(copied[0].content).not.toBe("very-secret");
  });

  it("does not permit a subsidiary to overwrite an unrelated target", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: {
          getSubsidiaryIds: (tid) => tid === "parent" ? ["sub-1"] : [],
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "categories",
      table: posts,
      validator: schema,
    });

    const res = await resource.request("/sync-downstream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetTenantIds: ["other-tenant"] }),
    });
    expect(res.status).toBe(403);
    const leaked = await adapter.findMany(posts, {
      where: (cols, { eq }: any) => eq(cols.tenantId, "other-tenant"),
    });
    expect(leaked).toHaveLength(0);
  });
});
