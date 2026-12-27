/**
 * MySQL table factories for the webhook package.
 * The single column contract — `schema/mysql.sql` and the docs gists are
 * generated from these factories (scripts/generate-table-gists.mjs).
 * Instant columns are `datetime(3)`, never `timestamp`: the canonical
 * value is a UTC ISO instant, and MySQL TIMESTAMP converts through
 * the session time zone, caps at 2038, and (without fsp) drops
 * milliseconds — all live-verified. DATETIME(3) stores the UTC wall
 * time Drizzle's date-mode mapper writes/reads, ms-exact, to 9999.
 */

import { mysqlTable, varchar, text, json, datetime, int, boolean, index } from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareOutboxTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("webhook_outboxeses", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    resource: varchar("resource", { length: 191 }).notNull(),
    recordId: varchar("record_id", { length: 64 }).notNull(),
    event: varchar("event", { length: 32 }).notNull(),
    payload: json("payload"),
    headers: json("headers"),
    tenantId: varchar("tenant_id", { length: 64 }),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    attempts: int("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextRetryAt: datetime("next_retry_at", { fsp: 3 }),
    createdAt: datetime("created_at", { fsp: 3 }).notNull(),
    updatedAt: datetime("updated_at", { fsp: 3 }),
  }, (table) => [
    // Due-work poll: status + retry time (perf B).
    index(`${name}_status_retry_idx`).on(table.status, table.nextRetryAt),
  ]);
}

export function declareWebhookDeliveryTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("webhook_deliveries", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    outboxId: varchar("outbox_id", { length: 64 }),
    endpointUrl: varchar("endpoint_url", { length: 512 }).notNull(),
    event: varchar("event", { length: 32 }).notNull(),
    attempt: int("attempt").notNull().default(1),
    statusCode: int("status_code"),
    durationMs: int("duration_ms").notNull().default(0),
    error: text("error"),
    requestHeaders: json("request_headers"),
    requestPayload: json("request_payload"),
    responseBody: text("response_body"),
    tenantId: varchar("tenant_id", { length: 64 }),
    timestamp: datetime("timestamp", { fsp: 3 }).notNull(),
  }, (table) => [
    // Delivery log list: tenant scope, newest first (perf B).
    index(`${name}_tenant_timestamp_idx`).on(table.tenantId, table.timestamp),
  ]);
}

export function declareWebhookEndpointTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("webhook_endpoints", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    name: varchar("name", { length: 191 }),
    description: text("description"),
    url: varchar("url", { length: 512 }).notNull(),
    secret: varchar("secret", { length: 128 }).notNull(),
    events: json("events"),
    headers: json("headers"),
    enabled: boolean("enabled").notNull().default(true),
    tenantId: varchar("tenant_id", { length: 64 }),
    createdAt: datetime("created_at", { fsp: 3 }),
    updatedAt: datetime("updated_at", { fsp: 3 }),
  }, (table) => [
    // Endpoint list is tenant-scoped (perf B).
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type OutboxTable = ReturnType<typeof declareOutboxTable>;
export type WebhookDeliveryTable = ReturnType<typeof declareWebhookDeliveryTable>;
export type WebhookEndpointTable = ReturnType<typeof declareWebhookEndpointTable>;
