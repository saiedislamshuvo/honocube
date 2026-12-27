/**
 * SQLite / Cloudflare D1 table factories for the webhook package.
 * The single column contract — `schema/sqlite.sql` and the docs gists are
 * generated from these factories (scripts/generate-table-gists.mjs).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareOutboxTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("webhook_outboxeses", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    event: text("event").notNull(),
    payload: text("payload"), // JSON
    headers: text("headers"), // JSON
    tenantId: text("tenant_id"),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextRetryAt: text("next_retry_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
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
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    outboxId: text("outbox_id"),
    endpointUrl: text("endpoint_url").notNull(),
    event: text("event").notNull(),
    attempt: integer("attempt").notNull().default(1),
    statusCode: integer("status_code"),
    durationMs: integer("duration_ms").notNull().default(0),
    error: text("error"),
    requestHeaders: text("request_headers"), // JSON
    requestPayload: text("request_payload"), // JSON
    responseBody: text("response_body"),
    tenantId: text("tenant_id"),
    timestamp: text("timestamp").notNull(),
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
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    name: text("name"),
    description: text("description"),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    events: text("events"), // JSON array
    headers: text("headers"), // JSON object
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    tenantId: text("tenant_id"),
    createdAt: text("created_at"),
    updatedAt: text("updated_at"),
  }, (table) => [
    // Endpoint list is tenant-scoped (perf B).
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type OutboxTable = ReturnType<typeof declareOutboxTable>;
export type WebhookDeliveryTable = ReturnType<typeof declareWebhookDeliveryTable>;
export type WebhookEndpointTable = ReturnType<typeof declareWebhookEndpointTable>;
