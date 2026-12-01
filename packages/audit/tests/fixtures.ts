import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createDrizzleAdapter } from "@honocube/api";

export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  content: text("content"),
  price: integer("price"),
  tenantId: text("tenant_id"),
  version: integer("version").default(1),
});

export async function createTestDb() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT,
    price INTEGER,
    tenant_id TEXT,
    version INTEGER DEFAULT 1
  )`);
  const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });
  return { client, db, adapter };
}
