import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

const postsSchema = z.object({
  title: z.string(),
  content: z.string().optional(),
  slug: z.string().optional(),
  status: z.string().optional(),
});

describe("Aggregate field-level read policy (issue #328)", () => {
  it("rejects group-by on a field hidden by FLAC", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: postsSchema,
      fields: {
        content: { read: false },
      },
      aggregate: {
        allowedGroupBy: ["content", "status"],
        allowedFields: ["count", "price"],
      },
      methods: ["list", "detail", "aggregate"],
    });

    // Even though aggregate.allowedGroupBy explicitly allows content, the
    // stricter field read policy still forbids it, just as GET detail strips it.
    const response = await resource.request("/aggregate?groupBy=content&metrics=count");
    expect(response.status).toBe(403);
    const body: any = await response.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("FIELD_FORBIDDEN");
  });

  it("allows group-by and metrics when the caller's role can read them", async () => {
    const { adapter } = await createTestDb();
    await adapter.insert(posts, { title: "One", content: "Secret 1", status: "published" });
    await adapter.insert(posts, { title: "Two", content: "Secret 2", status: "draft" });
    await adapter.insert(posts, { title: "Three", content: "Secret 3", status: "published" });

    const app = createApp<{ Bindings: Record<string, unknown> }, { role: string }>({
      adapter,
      getContext: () => ({ role: "editor" }),
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: postsSchema,
      fields: {
        content: { read: false },
        status: { read: ["editor"] },
      },
      aggregate: { allowedGroupBy: ["status", "content"] },
      methods: ["list", "detail", "aggregate"],
    });

    const allowed = await resource.request("/aggregate?groupBy=status&metrics=count");
    expect(allowed.status).toBe(200);
    const body: any = await allowed.json();
    expect(body.success).toBe(true);
    expect(body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "published", count: 2 }),
      expect.objectContaining({ status: "draft", count: 1 }),
    ]));
  });

  it("rejects group-by that exceeds the caller's role but is permitted to admins", async () => {
    const { adapter } = await createTestDb();
    const app = createApp<{ Bindings: Record<string, unknown> }, { role: string }>({
      adapter,
      getContext: () => ({ role: "viewer" }),
    });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: postsSchema,
      fields: { status: { read: ["editor", "admin"] } },
      aggregate: { allowedGroupBy: ["status"] },
      methods: ["list", "detail", "aggregate"],
    });

    const response = await resource.request("/aggregate?groupBy=status&metrics=count");
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("FIELD_FORBIDDEN");
  });
});
