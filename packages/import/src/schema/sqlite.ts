/**
 * SQLite table factory for async import jobs.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export function declareImportJobTable(name = "import_jobs") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    collection: text("collection").notNull(),
    status: text("status").notNull().default("pending"),
    totalRows: integer("total_rows").notNull().default(0),
    processedRows: integer("processed_rows").notNull().default(0),
    creates: integer("creates").notNull().default(0),
    updates: integer("updates").notNull().default(0),
    errors: integer("errors").notNull().default(0),
    error: text("error"),
    tenantId: text("tenant_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
  });
}
