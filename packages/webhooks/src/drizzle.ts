/**
 * Drizzle-backed stores (optional — import from `@honocube/webhooks/drizzle`).
 * JSON fields are stored as JSON strings and parsed on read so the adapters
 * behave identically across SQLite/Postgres/MySQL.
 */

import { eq, and, desc, lte, isNull, or, sql } from "drizzle-orm";
import type {
  OutboxRecord,
  WebhookDeliveryRecord,
  WebhookEndpoint,
  WebhookDeliveryFilter,
} from "@honocube/contracts";
import type { OutboxStore, DeliveryStore, WebhookEndpointStore } from "./store.js";

function ser(value: unknown): string | null {
  return value === undefined || value === null ? null : typeof value === "string" ? value : JSON.stringify(value);
}

function de(value: unknown): any {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

export function createDrizzleOutboxStore(options: { db: any; table: any }): OutboxStore {
  const { db, table } = options;

  const toRow = (e: OutboxRecord) => ({
    id: e.id,
    resource: e.resource,
    recordId: String(e.recordId),
    event: e.event,
    payload: ser(e.payload),
    headers: ser(e.headers),
    tenantId: e.tenantId == null ? null : String(e.tenantId),
    status: e.status,
    attempts: e.attempts,
    lastError: e.lastError ?? null,
    nextRetryAt: e.nextRetryAt ?? null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt ?? null,
  });

  const fromRow = (r: any): OutboxRecord => ({
    id: r.id,
    resource: r.resource,
    recordId: r.recordId,
    event: r.event,
    payload: de(r.payload),
    headers: de(r.headers),
    tenantId: r.tenantId ?? null,
    status: r.status,
    attempts: r.attempts,
    lastError: r.lastError ?? null,
    nextRetryAt: r.nextRetryAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? null,
  });

  return {
    inTransaction(tx) {
      return createDrizzleOutboxStore({ db: tx.getDb(), table });
    },
    async record(entry) {
      await db.insert(table).values(toRow(entry));
      return entry;
    },
    async listDue(limit = 50) {
      const now = new Date().toISOString();
      const rows = await db
        .select()
        .from(table)
        .where(and(eq(table.status, "pending"), or(isNull(table.nextRetryAt), lte(table.nextRetryAt, now))))
        .orderBy(desc(table.createdAt))
        .limit(limit);
      return rows.map(fromRow);
    },
    async updateStatus(id, patch) {
      await db
        .update(table)
        .set({
          status: patch.status,
          attempts: patch.attempts ?? 0,
          lastError: patch.lastError ?? null,
          nextRetryAt: patch.nextRetryAt ?? null,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(table.id, id));
    },
    async clear() {
      await db.delete(table);
    },
  };
}

export function createDrizzleDeliveryStore(options: { db: any; table: any }): DeliveryStore {
  const { db, table } = options;

  const toRow = (d: WebhookDeliveryRecord) => ({
    id: d.id,
    outboxId: d.outboxId ?? null,
    endpointUrl: d.endpointUrl,
    event: d.event,
    attempt: d.attempt,
    statusCode: d.statusCode ?? null,
    durationMs: d.durationMs,
    error: d.error ?? null,
    requestHeaders: ser(d.requestHeaders),
    requestPayload: ser(d.requestPayload),
    responseBody: d.responseBody ?? null,
    timestamp: d.timestamp,
  });

  const fromRow = (r: any): WebhookDeliveryRecord => ({
    id: r.id,
    outboxId: r.outboxId ?? undefined,
    endpointUrl: r.endpointUrl,
    event: r.event,
    attempt: r.attempt,
    statusCode: r.statusCode ?? null,
    durationMs: r.durationMs,
    error: r.error ?? null,
    requestHeaders: de(r.requestHeaders),
    requestPayload: de(r.requestPayload),
    responseBody: r.responseBody ?? null,
    timestamp: r.timestamp,
  });

  return {
    async record(delivery) {
      await db.insert(table).values(toRow(delivery));
    },
    async get(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return rows.length > 0 ? fromRow(rows[0]) : undefined;
    },
    async list(filter?: WebhookDeliveryFilter) {
      let query = db.select().from(table).orderBy(desc(table.timestamp));
      if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);
      const rows = await query;
      let result = rows.map(fromRow);
      if (filter?.endpointUrl) result = result.filter((d: WebhookDeliveryRecord) => d.endpointUrl === filter.endpointUrl);
      if (filter?.event) result = result.filter((d: WebhookDeliveryRecord) => d.event === filter.event);
      return result;
    },
    async clear() {
      await db.delete(table);
    },
  };
}

export function createDrizzleWebhookEndpointStore(options: {
  db: any;
  table: any;
  initialEndpoints?: WebhookEndpoint[];
}): WebhookEndpointStore {
  const { db, table } = options;

  const toRow = (e: WebhookEndpoint) => ({
    id: e.id,
    name: e.name ?? null,
    description: e.description ?? null,
    url: e.url,
    secret: e.secret,
    events: ser(e.events),
    headers: ser(e.headers),
    enabled: e.enabled,
    tenantId: e.tenantId ?? null,
    createdAt: e.createdAt ?? null,
    updatedAt: e.updatedAt ?? null,
  });

  const fromRow = (r: any): WebhookEndpoint => ({
    id: r.id,
    name: r.name ?? undefined,
    description: r.description ?? undefined,
    url: r.url,
    secret: r.secret,
    events: de(r.events) ?? ["*"],
    headers: de(r.headers),
    enabled: r.enabled !== false,
    disabled: r.enabled === false,
    tenantId: r.tenantId ?? undefined,
    createdAt: r.createdAt ?? undefined,
    updatedAt: r.updatedAt ?? undefined,
  });

  return {
    async list(tenantId) {
      const rows = await db.select().from(table);
      const all = rows.map(fromRow);
      if (!tenantId) return all;
      return all.filter((ep: WebhookEndpoint) => !ep.tenantId || ep.tenantId === tenantId);
    },
    async get(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return rows.length > 0 ? fromRow(rows[0]) : undefined;
    },
    async register(endpoint) {
      const item: WebhookEndpoint = {
        ...endpoint,
        id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        events: endpoint.events?.length ? endpoint.events : ["*"],
        enabled: endpoint.enabled !== false,
        createdAt: endpoint.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await db.insert(table).values(toRow(item));
      return item;
    },
    async update(id, updates) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      if (rows.length === 0) return undefined;
      const updated: WebhookEndpoint = {
        ...fromRow(rows[0]),
        ...updates,
        id,
        updatedAt: new Date().toISOString(),
      };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      if (rows.length === 0) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
  };
}
