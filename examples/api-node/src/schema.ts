import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { declareSqliteIdempotencyTable } from "@honocube/api";
import { declareAuditTable } from "@honocube/audit/schema/sqlite";

/**
 * Your table. Honocube imposes no schema — you own the DDL/migrations
 * (see migrations/0001_init.sql, applied by `yarn migrate`).
 */
export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  content: text("content"),
  // Optimistic-concurrency version for If-Match compare-and-swap
  // writes. libSQL/SQLite here has interactive transactions, so no
  // write-guard table is needed (that is for batch-only drivers
  // like D1 — see the Workers example).
  version: integer("version").notNull().default(1),
});

/**
 * Backing table for the shipped `createSqliteIdempotencyStorage`
 * shared store. Declared here so Drizzle tooling sees it; the
 * migration creates it. It is what makes `runtime: "node-multi"`
 * safe for idempotency (no per-instance in-memory key space).
 */
export const honocubeIdempotency = declareSqliteIdempotencyTable();

/**
 * Audit plugin table (table-owning plugin, end to end): the
 * factory declares the same table the feature-tables cookbook
 * gist shows for SQLite; migrations/0002_audit_logs.sql creates
 * it. Honocube never creates it — you own the migration. An
 * existing table with different property names would work via
 * the adapter's `columns: { tenantId: "orgId" }` mapping instead.
 */
export const auditLogs = declareAuditTable();
