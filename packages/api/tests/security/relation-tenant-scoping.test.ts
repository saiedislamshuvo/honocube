import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, users, posts } from "../fixtures/db.js";

describe("Relation tenant scoping and nested child writes (issue #282)", () => {
  it("does not expose cross-tenant related rows through with", async () => {
    const { adapter } = await createTestDb();
    let tenant = "tenant-A";
    const app = createApp<{ Bindings: Record<string, unknown> }, { tenantId: string }>({
      adapter,
      getContext: () => ({ tenantId: tenant }),
      tenancy: {
        field: "tenantId",
        resolve: (_c: any, appContext: any) => appContext.tenantId,
      },
    });

    const authorA: any = await adapter.insert(users, { name: "Author A", email: "a@example.com", tenantId: "tenant-A" });
    const authorB: any = await adapter.insert(users, { name: "Author B", email: "b@example.com", tenantId: "tenant-B" });
    await adapter.insert(posts, { title: "Post A", authorId: authorA.id, tenantId: "tenant-A" });
    await adapter.insert(posts, { title: "Post B", authorId: authorB.id, tenantId: "tenant-B" });

    const resource = app.defineResource({ public: true, name: "posts",
      queryKey: "posts",
      table: posts,
      validator: z.object({ title: z.string().optional() }),
      relations: {
        one: [
          { name: "author", table: users, foreignKey: "authorId", referenceKey: "id" },
        ],
      },
      with: { author: true },
    });

    // Tenant A sees its own post and its own author.
    const listA = await resource.request("/", { method: "GET" });
    const bodyA: any = await listA.json();
    expect(bodyA.data.length).toBe(1);
    expect(bodyA.data[0].title).toBe("Post A");
    expect(bodyA.data[0].author).toBeTruthy();
    expect(bodyA.data[0].author.name).toBe("Author A");

    // Tenant B's post is not returned at all (root tenancy).
    // Even if a post were visible, its cross-tenant author would be stripped.
    tenant = "tenant-B";
    const listB = await resource.request("/", { method: "GET" });
    const bodyB: any = await listB.json();
    expect(bodyB.data.length).toBe(1);
    expect(bodyB.data[0].title).toBe("Post B");
    expect(bodyB.data[0].author).toBeTruthy();
    expect(bodyB.data[0].author.name).toBe("Author B");
  });

  it("stamps nested child rows with the caller tenant", async () => {
    const { adapter } = await createTestDb();
    const app = createApp<{ Bindings: Record<string, unknown> }, { tenantId: string }>({
      adapter,
      getContext: () => ({ tenantId: "tenant-A" }),
      tenancy: {
        field: "tenantId",
        resolve: (_c: any, appContext: any) => appContext.tenantId,
      },
    });

    const author: any = await adapter.insert(users, { name: "Author", email: "a@example.com", tenantId: "tenant-A" });

    const resource = app.defineResource({ public: true, name: "users",
      queryKey: "users",
      table: users,
      validator: z.object({ name: z.string().optional() }),
      relations: {
        many: [
          {
            name: "posts",
            table: posts,
            foreignKey: "authorId",
            referenceKey: "id",
            schema: z.object({
              title: z.string(),
              tenantId: z.string().optional(),
            }),
          },
        ],
      },
    });

    const res = await resource.request(`/${author.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Author Updated",
        posts: [{ title: "Nested post" }],
      }),
    });
    expect(res.status).toBe(200);

    const nested: any = await adapter.findFirst(posts, {
      where: (cols: any, { eq }: any) => eq(cols.title, "Nested post"),
    });
    expect(nested).toBeTruthy();
    expect(nested.tenantId).toBe("tenant-A");
  });

  it("validates nested child rows against the relation schema", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const author: any = await adapter.insert(users, { name: "Author", email: "a@example.com" });

    const resource = app.defineResource({ public: true, name: "users",
      queryKey: "users",
      table: users,
      validator: z.object({ name: z.string().optional() }),
      relations: {
        many: [
          {
            name: "posts",
            table: posts,
            foreignKey: "authorId",
            referenceKey: "id",
            schema: z.object({
              title: z.string().min(3),
            }),
          },
        ],
      },
    });

    // Invalid child (title too short) must be rejected before any write.
    const res = await resource.request(`/${author.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Author Updated",
        posts: [{ title: "x" }],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects nested child rows that hop to another tenant", async () => {
    const { adapter } = await createTestDb();
    const app = createApp<{ Bindings: Record<string, unknown> }, { tenantId: string }>({
      adapter,
      getContext: () => ({ tenantId: "tenant-A" }),
      tenancy: {
        field: "tenantId",
        resolve: (_c: any, appContext: any) => appContext.tenantId,
      },
    });

    const author: any = await adapter.insert(users, { name: "Author", email: "a@example.com", tenantId: "tenant-A" });

    const resource = app.defineResource({ public: true, name: "users",
      queryKey: "users",
      table: users,
      validator: z.object({ name: z.string().optional() }),
      relations: {
        many: [
          {
            name: "posts",
            table: posts,
            foreignKey: "authorId",
            referenceKey: "id",
            schema: z.object({
              title: z.string(),
              tenantId: z.string().optional(),
            }),
          },
        ],
      },
    });

    const res = await resource.request(`/${author.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Author Updated",
        posts: [{ title: "Hopping post", tenantId: "tenant-B" }],
      }),
    });
    expect(res.status).toBe(403);
  });

  it("stamps and validates children during imperative nested creates (issue #365)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      getContext: () => ({ tenantId: "tenant-A" }),
      tenancy: { field: "tenantId", resolve: (_c: any, appContext: any) => appContext.tenantId },
    });
    const resource = app.defineResource({ public: true, name: "users",
      table: users,
      validator: z.object({ name: z.string(), email: z.string() }),
      relations: {
        many: [{
          name: "posts",
          table: posts,
          foreignKey: "authorId",
          referenceKey: "id",
          schema: z.object({ title: z.string().min(3), tenantId: z.string().optional() }),
        }],
      },
    });
    const invalid = await resource.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Invalid parent", email: "invalid@example.com", posts: [{ title: "x" }] }),
    });
    expect(invalid.status).toBe(400);
    expect(await adapter.count(posts)).toBe(0);

    const foreign = await resource.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Foreign parent", email: "foreign@example.com", posts: [{ title: "Cross tenant", tenantId: "tenant-B" }] }),
    });
    expect(foreign.status).toBe(403);
    expect(await adapter.count(posts)).toBe(0);

    const created = await resource.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Created parent", email: "parent@example.com", posts: [{ title: "Joined child" }] }),
    });
    expect(created.status).toBe(201);
    const createdBody: any = await created.json();
    const child: any = await adapter.findFirst(posts, {
      where: (cols: any, { eq }: any) => eq(cols.title, "Joined child"),
    });
    expect(child.authorId).toBe(createdBody.data.id);
    expect(child.tenantId).toBe("tenant-A");
  });
});
