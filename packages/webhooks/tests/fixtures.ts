import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createDrizzleAdapter } from "@honocube/api";

export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
});

export async function createTestDb() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL
  )`);
  await client.execute(`CREATE TABLE webhook_outboxes (
    id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
    event TEXT NOT NULL, payload TEXT, headers TEXT, tenant_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, next_retry_at TEXT, created_at TEXT NOT NULL, updated_at TEXT
  )`);
  await client.execute(`CREATE TABLE webhook_deliveries (
    id TEXT PRIMARY KEY, outbox_id TEXT, endpoint_url TEXT NOT NULL,
    event TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, status_code INTEGER,
    duration_ms INTEGER NOT NULL DEFAULT 0, error TEXT, request_headers TEXT,
    request_payload TEXT, response_body TEXT, tenant_id TEXT, timestamp TEXT NOT NULL
  )`);
  await client.execute(`CREATE TABLE webhook_endpoints (
    id TEXT PRIMARY KEY, name TEXT, description TEXT, url TEXT NOT NULL, secret TEXT NOT NULL,
    events TEXT, headers TEXT, enabled INTEGER NOT NULL DEFAULT true, tenant_id TEXT,
    created_at TEXT, updated_at TEXT
  )`);
  const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });
  return { client, db, adapter };
}
