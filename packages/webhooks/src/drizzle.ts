/**
 * Drizzle-backed stores (optional — import from `@honocube/webhooks/drizzle`).
 * JSON fields are stored as JSON strings and parsed on read so the adapters
 * behave identically across SQLite/Postgres/MySQL.
 */

import { eq, and, desc, lte, isNull, isNotNull, or, gte, lt } from "drizzle-orm";
import type {
  OutboxRecord,
  WebhookDeliveryRecord,
  WebhookEndpoint,
  WebhookDeliveryFilter,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  normalizeTenantScope,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

/** SQL tenant predicate for a table column (C4); undefined = system scope. */
const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};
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
    enlistStatement(entry, tx) {
      // Statement built from the mutation's own db instance so the
      // driver batch executes it atomically with the write.
      const batchDb = typeof tx?.getDb === "function" ? tx.getDb() : db;
      return batchDb.insert(table).values(toRow(entry));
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
    async clear(scope) {
      const cond = tenantCond(scope, table.tenantId);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
      // No tenant column + tenant scope: fail closed, delete nothing.
    },
  };
}

export function createDrizzleDeliveryStore(options: { db: any; table: any }): DeliveryStore {
  const { db, table } = options;

  const toRow = (d: WebhookDeliveryRecord) => ({
    id: d.id,
    // Only written when the consumer's table has the tenant_id column
    // (added by the C4 schema factories; existing tables need
    // `ALTER TABLE webhook_deliveries ADD COLUMN tenant_id TEXT`).
    ...(table.tenantId ? { tenantId: d.tenantId ?? null } : {}),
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
    tenantId: r.tenantId ?? null,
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
    async get(id, scope) {
      const cond = andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]);
      const rows = await db.select().from(table).where(cond).limit(1);
      const delivery = rows.length > 0 ? fromRow(rows[0]) : undefined;
      // JS backstop for tables without a tenant column: fail closed.
      return delivery && tenantScopeMatches(scope, delivery.tenantId) ? delivery : undefined;
    },
    async list(filter: WebhookDeliveryFilter) {
      const scope = normalizeTenantScope(filter?.tenant ?? filter?.tenantId);
      if (!scope) return []; // No scope = no deliveries, never all tenants (C4).
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (filter?.endpointUrl) conds.push(eq(table.endpointUrl, filter.endpointUrl));
      if (filter?.event) conds.push(eq(table.event, filter.event));
      // Status predicate in SQL, BEFORE limit (perf B): filtering after
      // LIMIT returned short/empty pages whenever the newest rows were
      // mostly the other status. Success = no error and 2xx; failure is
      // its exact negation (NULL status_code counts as failure).
      if (filter?.status === "success") {
        conds.push(isNull(table.error), gte(table.statusCode, 200), lt(table.statusCode, 300));
      } else if (filter?.status === "failure") {
        conds.push(or(
          isNotNull(table.error),
          isNull(table.statusCode),
          lt(table.statusCode, 200),
          gte(table.statusCode, 300)
        ));
      }
      let query = db.select().from(table).$dynamic();
      const where = andAll(conds);
      if (where) query = query.where(where);
      query = query.orderBy(desc(table.timestamp));
      if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);
      const rows = await query;
      // JS tenant backstop only; status was decided in SQL.
      return rows.map(fromRow).filter((d: WebhookDeliveryRecord) =>
        tenantScopeMatches(scope, d.tenantId)
      );
    },
    async clear(scope) {
      const cond = tenantCond(scope, table.tenantId);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
      // No tenant column + tenant scope: fail closed, delete nothing.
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

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  return {
    async list(scope) {
      const cond = tenantCond(scope, table.tenantId);
      let query = db.select().from(table);
      if (cond) query = query.where(cond);
      const rows = await query;
      return rows.map(fromRow).filter((ep: WebhookEndpoint) =>
        tenantScopeMatches(scope, ep.tenantId)
      );
    },
    async get(id, scope) {
      const cond = andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]);
      const rows = await db.select().from(table).where(cond).limit(1);
      const endpoint = rows.length > 0 ? fromRow(rows[0]) : undefined;
      return endpoint && tenantScopeMatches(scope, endpoint.tenantId) ? endpoint : undefined;
    },
    async register(endpoint, scope) {
      const item: WebhookEndpoint = {
        ...endpoint,
        id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        events: endpoint.events?.length ? endpoint.events : ["*"],
        enabled: endpoint.enabled !== false,
        createdAt: endpoint.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const existing = await getRaw(item.id);
      // Cross-tenant id reuse is a 409, never a PK error or overwrite (C4).
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      if (existing) {
        item.createdAt = existing.createdAt ?? item.createdAt;
        await db.update(table).set(toRow(item)).where(eq(table.id, item.id));
      } else {
        await db.insert(table).values(toRow(item));
      }
      return item;
    },
    async update(id, updates, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated: WebhookEndpoint = {
        ...existing,
        ...updates,
        id,
        tenantId: existing.tenantId,
        updatedAt: new Date().toISOString(),
      };
      const cond = andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]);
      await db.update(table).set(toRow(updated)).where(cond);
      return updated;
    },
    async delete(id, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      const cond = andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]);
      await db.delete(table).where(cond);
      return true;
    },
  };
}
