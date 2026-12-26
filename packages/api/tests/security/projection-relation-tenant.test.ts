import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, users, posts, comments } from "../fixtures/db.js";

// P0.3 / H3: related-row tenant visibility is decided from the RAW row
// before projection. Hiding the tenant field, or the row simply lacking
// one, must not make a cross-tenant relation visible. Hierarchy-readable
// tenants (parent master data) are honoured.
describe("projection: relation tenant visibility (H3)", () => {
  const validator = z.object({ title: z.string().optional() });

  function appWith(adapter: any, tenant: string, hierarchy?: any) {
    return createApp({
      adapter,
      getContext: () => ({ tenantId: tenant }),
      tenancy: {
        field: "tenantId",
        resolve: (_c: any, ctx: any) => ctx.tenantId,
        ...(hierarchy ? { hierarchy } : {}),
      },
    } as any);
  }

  it("hiding tenantId on the relation does not expose a cross-tenant author", async () => {
    const { adapter } = await createTestDb();
    const app = appWith(adapter, "tenant-A");
    const authorB: any = await adapter.insert(users, { name: "Author B", email: "b@x.com", tenantId: "tenant-B" });
    const post: any = await adapter.insert(posts, { title: "Post A", authorId: authorB.id, tenantId: "tenant-A" });
    const resource = app.defineResource({
      public: true,
      name: "posts",
      queryKey: "posts",
      table: posts,
      validator,
      relations: {
        one: [{ name: "author", table: users, foreignKey: "authorId", referenceKey: "id", hidden: ["tenantId"] }],
      },
      with: { author: true },
    } as any);
    const body: any = await (await resource.request(`/${post.id}`)).json();
    expect(body.data.author).toBeNull();
  });

  it("a related row with no tenant value is not visible on a tenanted relation", async () => {
    const { adapter } = await createTestDb();
    const app = appWith(adapter, "tenant-A");
    const author: any = await adapter.insert(users, { name: "No Tenant", email: "n@x.com", tenantId: null });
    const post: any = await adapter.insert(posts, { title: "Post A", authorId: author.id, tenantId: "tenant-A" });
    const resource = app.defineResource({
      public: true,
      name: "posts",
      queryKey: "posts",
      table: posts,
      validator,
      relations: {
        one: [{ name: "author", table: users, foreignKey: "authorId", referenceKey: "id" }],
      },
      with: { author: true },
    } as any);
    const body: any = await (await resource.request(`/${post.id}`)).json();
    expect(body.data.author).toBeNull();
  });

  it("hierarchy-readable parent tenant author is visible (master data)", async () => {
    const { adapter } = await createTestDb();
    const app = appWith(adapter, "child", {
      getParentId: async (tid: string) => (tid === "child" ? ["parent"] : []),
    });
    const author: any = await adapter.insert(users, { name: "Parent Author", email: "p@x.com", tenantId: "parent" });
    const post: any = await adapter.insert(posts, { title: "Child Post", authorId: author.id, tenantId: "child" });
    const resource = app.defineResource({
      public: true,
      name: "posts",
      queryKey: "posts",
      table: posts,
      validator,
      tenancy: { masterData: true },
      relations: {
        one: [{ name: "author", table: users, foreignKey: "authorId", referenceKey: "id", hidden: ["tenantId"] }],
      },
      with: { author: true },
    } as any);
    const body: any = await (await resource.request(`/${post.id}`)).json();
    expect(body.data.author?.name).toBe("Parent Author");
    expect(body.data.author?.tenantId).toBeUndefined();
  });

  it("relation explicitly declared global (tenancy: false) stays visible", async () => {
    const { adapter } = await createTestDb();
    const app = appWith(adapter, "tenant-A");
    const post: any = await adapter.insert(posts, { title: "Post A", tenantId: "tenant-A" });
    await adapter.insert(comments, { postId: post.id, author: "anon", content: "hi" });
    const resource = app.defineResource({
      public: true,
      name: "posts",
      queryKey: "posts",
      table: posts,
      validator,
      relations: {
        many: [{
          name: "comments",
          table: comments,
          foreignKey: "postId",
          referenceKey: "id",
          schema: z.object({ content: z.string().optional() }),
          tenancy: false,
        }],
      },
      with: { comments: true },
    } as any);
    const body: any = await (await resource.request(`/${post.id}`)).json();
    expect(body.data.comments).toHaveLength(1);
    expect(body.data.comments[0].content).toBe("hi");
  });
});
