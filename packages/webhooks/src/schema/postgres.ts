/**
 * PostgreSQL table factories for the webhook package.
 * The single column contract — `schema/postgres.sql` and the docs gists are
 * generated from these factories (scripts/generate-table-gists.mjs).
 */

import { pgTable, text, integer, jsonb, timestamp, boolean, index } from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareOutboxTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("webhook_outboxeses", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    event: text("event").notNull(),
    payload: jsonb("payload"),
    headers: jsonb("headers"),
    tenantId: text("tenant_id"),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    outboxId: text("outbox_id"),
    endpointUrl: text("endpoint_url").notNull(),
    event: text("event").notNull(),
    attempt: integer("attempt").notNull().default(1),
    statusCode: integer("status_code"),
    durationMs: integer("duration_ms").notNull().default(0),
    error: text("error"),
    requestHeaders: jsonb("request_headers"),
    requestPayload: jsonb("request_payload"),
    responseBody: text("response_body"),
    tenantId: text("tenant_id"),
    timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" }).notNull(),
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    name: text("name"),
    description: text("description"),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    events: jsonb("events"),
    headers: jsonb("headers"),
    enabled: boolean("enabled").notNull().default(true),
    tenantId: text("tenant_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
  }, (table) => [
    // Endpoint list is tenant-scoped (perf B).
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type OutboxTable = ReturnType<typeof declareOutboxTable>;
export type WebhookDeliveryTable = ReturnType<typeof declareWebhookDeliveryTable>;
export type WebhookEndpointTable = ReturnType<typeof declareWebhookEndpointTable>;
