import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";

describe("Nested insert parent identity (issue #286)", () => {
  it("attaches nested children to the parent this request inserted", async () => {
    const { adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });

    const resource = defineResource({ public: true, name: "posts",
      queryKey: "posts",
      table: posts,
      validator: z.object({
        title: z.string(),
        id: z.number().optional(),
      }),
      relations: {
        many: [
          {
            name: "comments",
            table: comments,
            foreignKey: "postId",
            referenceKey: "id",
            schema: z.object({
              author: z.string(),
              content: z.string(),
            }),
          },
        ],
      },
    });

    // Two nested creates with non-monotonic explicit ids. The second parent
    // has a LOWER id than the first, so a "latest id" guess would attach its
    // children to the first parent.
    const first = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: 100,
        title: "Higher id parent",
        comments: [{ author: "a", content: "first child" }],
      }),
    });
    expect(first.status).toBe(201);

    const second = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: 50,
        title: "Lower id parent",
        comments: [{ author: "b", content: "second child" }],
      }),
    });
    expect(second.status).toBe(201);

    // Each child must reference its own parent.
    const firstChild: any = await adapter.findFirst(comments, {
      where: (cols: any, { eq }: any) => eq(cols.content, "first child"),
    });
    const secondChild: any = await adapter.findFirst(comments, {
      where: (cols: any, { eq }: any) => eq(cols.content, "second child"),
    });
    expect(firstChild.postId).toBe(100);
    expect(secondChild.postId).toBe(50);
  });

  it("attaches children to the generated parent id", async () => {
    const { adapter } = await createTestDb();
    const { defineResource } = createApp({ adapter });

    const resource = defineResource({ public: true, name: "posts",
      queryKey: "posts",
      table: posts,
      validator: z.object({
        title: z.string(),
      }),
      relations: {
        many: [
          {
            name: "comments",
            table: comments,
            foreignKey: "postId",
            referenceKey: "id",
            schema: z.object({
              author: z.string(),
              content: z.string(),
            }),
          },
        ],
      },
    });

    const res = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Generated id parent",
        comments: [
          { author: "a", content: "child one" },
          { author: "b", content: "child two" },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body: any = await res.json();
    const parentId = body.data.id;

    const children: any[] = await adapter.findMany(comments, {
      where: (cols: any, { eq }: any) => eq(cols.postId, parentId),
    });
    expect(children.length).toBe(2);
  });
});
