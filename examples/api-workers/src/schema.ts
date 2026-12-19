import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
  declareSqliteIdempotencyTable,
  declareSqliteWriteGuardTable,
} from "@honocube/api";

/**
 * Your table. Honocube imposes no schema — you own the DDL/migrations
 * (see migrations/0001_init.sql, which creates exactly these tables).
 */
export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  content: text("content"),
  // Optimistic-concurrency version: PATCH/DELETE with an If-Match
  // header become compare-and-swap writes. On D1 (batch-only, no
  // interactive transaction) those need the write-guard table below.
  version: integer("version").notNull().default(1),
});

/**
 * Opt-in Honocube tables this deployment uses. Declaring them here
 * keeps them visible to Drizzle tooling; the migration SQL creates
 * them. Neither table is created for you at runtime.
 *
 * - honocube_write_guard: required by `atomicity: { writeGuard: true }`
 *   so CAS writes on D1 abort the whole batch on a version mismatch
 *   instead of committing a partial write.
 * - honocube_idempotency: backing table for the shipped
 *   `createSqliteIdempotencyStorage` shared store.
 */
export const honocubeWriteGuard = declareSqliteWriteGuardTable();
export const honocubeIdempotency = declareSqliteIdempotencyTable();
