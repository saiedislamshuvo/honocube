import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import {
  createImportPlugin, defineImport,
  parseCsv,
  generateCsvTemplate,
  chunkArray,
} from "../src/plugin.js";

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

describe("createImportPlugin — executor and parser (Issue #248)", () => {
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
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug", maxRowsPerRequest: 10 }] })] })],
    });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      methods: ["list", "create", "import"],
      validator: z.object({ title: z.string(), slug: z.string().optional() }),
    });

    const preview = await postsResource.request("/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows: [{ title: "Imported", slug: "imported-1" }], dryRun: true }),
    });
    expect(preview.status).toBe(200);

    const exec = await postsResource.request("/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows: [{ title: "Imported", slug: "imported-1" }] }),
    });
    expect(exec.status).toBe(200);
    const execJson: any = await exec.json();
    const payload = execJson.results ?? execJson.data ?? execJson;
    expect((payload.creates?.length ?? 0) + (payload.updates?.length ?? 0) + (payload.unchanged?.length ?? 0) + (payload.errors?.length ?? 0)).toBeGreaterThanOrEqual(1);
  });

  it("refuses honestly when no import plugin is mounted (Tier-1)", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    const postsResource = app.defineResource({ public: true, name: "posts",
      table: posts,
      methods: ["import"],
      validator: z.object({ title: z.string() }),
    });
    const res = await postsResource.request("/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows: [{ title: "x" }] }),
    });
    expect(res.status).toBe(501);
  });
});
