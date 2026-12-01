import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import {
  createImportFeature,
  createMemoryImportJobStore,
  parseCsv,
  generateCsvTemplate,
  chunkArray,
} from "../src/feature.js";

const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  slug: text("slug"),
});

async function setup() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    slug TEXT
  )`);
  return { client, db, adapter: createDrizzleAdapter(db, { dialect: "sqlite" }) };
}

describe("createImportFeature — executor, parser, jobs (Issue #248)", () => {
  it("parses CSV and generates templates (shared parser)", () => {
    const parsed = parseCsv("title,slug\nHello,hello\nWorld,world");
    expect(parsed.headers).toEqual(["title", "slug"]);
    expect(parsed.rows).toHaveLength(2);
    const template = generateCsvTemplate([{ key: "title" } as any]);
    expect(template).toContain("title");
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toHaveLength(3);
  });

  it("runs the FK-resolution executor through the kernel routes", async () => {
    const { adapter } = await setup();
    const app = createApp({
      adapter,
      features: [createImportFeature()],
    });
    const postsResource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "create", "import-preview", "import-execute", "import-template"],
      import: { lookupBy: "slug", maxRowsPerRequest: 10 },
      validator: z.object({ title: z.string(), slug: z.string().optional() }),
    });

    const template = await postsResource.request("/import/template", { method: "GET" });
    expect(template.status).toBe(200);

    const preview = await postsResource.request("/import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ title: "Imported", slug: "imported-1" }]),
    });
    expect(preview.status).toBe(200);

    const exec = await postsResource.request("/import/execute", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ title: "Imported", slug: "imported-1" }]),
    });
    expect(exec.status).toBe(200);
    const execJson: any = await exec.json();
    const payload = execJson.results ?? execJson.data ?? execJson;
    expect((payload.creates?.length ?? 0) + (payload.updates?.length ?? 0) + (payload.unchanged?.length ?? 0) + (payload.errors?.length ?? 0)).toBeGreaterThanOrEqual(1);
  });

  it("refuses honestly when no import feature is mounted (Tier-1)", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    const postsResource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["import-execute", "import-template"],
      import: { lookupBy: "slug" },
      validator: z.object({ title: z.string() }),
    });
    const res = await postsResource.request("/import/execute", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ title: "x" }]),
    });
    expect(res.status).toBe(501);
  });

  it("tracks async chunked jobs behind the ImportJobStore port", async () => {
    const { adapter } = await setup();
    const jobStore = createMemoryImportJobStore();
    const app = createApp({
      adapter,
      features: [createImportFeature({ jobStore })],
    });
    const api = app.defineApi({});

    const create = await api.request("/import-jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        collection: "posts",
        rows: [{ title: "a" }, { title: "b" }, { title: "c" }],
        chunkSize: 2,
      }),
    });
    expect(create.status).toBe(201);
    const job = ((await create.json()) as any).data;
    const listed = await api.request("/import-jobs");
    expect(((await listed.json()) as any).data).toHaveLength(1);

    // Guard
    const denyApp = createApp({
      adapter,
      features: [createImportFeature({ authorize: async () => false })],
    });
    expect((await denyApp.defineApi({}).request("/import-jobs")).status).toBe(403);
    expect(job.id).toBeTruthy();
  });
});
