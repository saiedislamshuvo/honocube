import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { createImportFeature } from "../../../import/src/index.js";
import { createTestDb, posts } from "../fixtures/db.js";

describe("Async import jobs execute real imports (issue #288)", () => {
  it("imports rows and reports real counts", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ features: [createImportFeature()], adapter });

    const postsResource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create", "update", "delete", "import-preview", "import-execute"],
      import: { lookupBy: "slug", maxRowsPerRequest: 10 },
      validator: z.object({ title: z.string(), slug: z.string() }),
    });
    const api = app.defineApi({ posts: postsResource });

    const res = await api.request("/import-jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "posts",
        rows: [
          { title: "Async One", slug: "async-1" },
          { title: "Async Two", slug: "async-2" },
        ],
      }),
    });
    expect(res.status).toBe(201);

    // The rows are actually imported into the database.
    const first: any = await adapter.findFirst(posts, {
      where: (cols: any, { eq }: any) => eq(cols.slug, "async-1"),
    });
    const second: any = await adapter.findFirst(posts, {
      where: (cols: any, { eq }: any) => eq(cols.slug, "async-2"),
    });
    expect(first.title).toBe("Async One");
    expect(second.title).toBe("Async Two");

    // The job reports real creates, not fabricated completion.
    const jobs: any = await (await api.request("/import-jobs")).json();
    const job = jobs.data.find((j: any) => j.collection === "posts");
    expect(job.status).toBe("completed");
    expect(job.creates).toBe(2);
    expect(job.errors).toBe(0);
  });

  it("reports failure for a non-import resource instead of fake completion", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ features: [createImportFeature()], adapter });

    // No import config: the resource cannot run the import engine.
    const plainResource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create"],
      validator: z.object({ title: z.string() }),
    });
    const api = app.defineApi({ posts: plainResource });

    const res = await api.request("/import-jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "posts",
        rows: [{ title: "Will not import" }],
      }),
    });
    expect(res.status).toBe(201);

    const jobs: any = await (await api.request("/import-jobs")).json();
    const job = jobs.data.find((j: any) => j.collection === "posts");
    expect(job.status).toBe("failed");
    expect(job.errors).toBe(1);
  });
});
