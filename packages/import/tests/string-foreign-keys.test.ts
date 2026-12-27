import { describe, it, expect } from "vitest";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import { createImportPlugin, defineImport } from "../src/plugin.js";

const organizations = sqliteTable("organizations", { id: text("id").primaryKey(), name: text("name").notNull() });
const items = sqliteTable("items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug"),
  organizationId: text("organization_id").notNull(),
});

it.each([
  { input: "org-alpha", label: "actual string foreign key" },
  { input: "Missing name", label: "human-readable reference key" },
])("accepts supplied $label in import rows", async ({ input }) => {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute("CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  await client.execute("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT, organization_id TEXT NOT NULL)");
  await db.insert(organizations).values({ id: "org-alpha", name: "Organizations First" });
  const engineFeature = createImportPlugin({ imports: [defineImport({ name: "items-import", sheets: [{ resource: "items", lookupBy: "slug" }] })] });
  const app = createApp({ adapter: createDrizzleAdapter(db, { dialect: "sqlite" }), plugins: [engineFeature] });
  const resource = app.defineResource({ public: true, name: "items", table: items,
    methods: ["import"],
    validator: z.object({ slug: z.string(), organizationId: z.string() }),
    relations: { one: [{ name: "organization", table: organizations, foreignKey: "organizationId", referenceKey: "id" }] },
  });
  const response = await resource.request("/import", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows: [{ slug: input, organizationId: "org-alpha" }] }),
  });
  expect(response.status).toBe(200);
  const result: any = await response.json();
  expect(result.results.creates).toHaveLength(1);
  expect(result.results.creates[0].organizationId).toBe("org-alpha");
});

it("still rejects a supplied unknown foreign key", async () => {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute("CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  await client.execute("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT, organization_id TEXT NOT NULL)");
  const app = createApp({ adapter: createDrizzleAdapter(db, { dialect: "sqlite" }), plugins: [createImportPlugin({ imports: [defineImport({ name: "items-import", sheets: [{ resource: "items", lookupBy: "slug" }] })] })] });
  const resource = app.defineResource({ public: true, name: "items", table: items,
    methods: ["import"],
    validator: z.object({ slug: z.string(), organizationId: z.string() }),
    relations: { one: [{ name: "organization", table: organizations, foreignKey: "organizationId", referenceKey: "id" }] },
  });
  const response = await resource.request("/import", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows: [{ slug: "missing", organizationId: "not-found" }] }),
  });
  const results = (await response.json() as any).results;
  expect(results.creates).toHaveLength(0);
  expect(results.errors[0].error).toContain("Foreign key resolution failed");
});
