/**
 * Persistence ports for the webhook package (RFC 0002 §3.1): outbox rows,
 * delivery log, and the endpoint registry. Memory adapters for tests/demos;
 * the Drizzle adapters live in `./drizzle.js`. No schema is imposed — the
 * optional table factories in `./schema/*` define the canonical row shapes.
 *
 * Tenant isolation (C4): every read/write/clear takes an explicit
 * `PluginTenantScope`. A by-id object owned by another tenant reads as
 * absent; registering an id that exists under another tenant throws
 * `PluginTenantConflictError` (409) instead of overwriting it; clearing
 * only clears the caller's tenant. Trusted operator/dispatch code passes
 * `SYSTEM_TENANT_SCOPE` explicitly — there is no implicit all-tenants mode.
 */

import type {
  OutboxRecord,
  OutboxStore,
  WebhookDeliveryRecord,
  WebhookEndpoint,
  WebhookDeliveryFilter,
  PluginTenantScope,
} from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import {
  tenantScopeMatches,
  normalizeTenantScope,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";


/** The outbox port is defined once in contracts; re-exported here. */
export type { OutboxStore } from "@honocube/contracts";

export interface DeliveryStore {
  record(delivery: WebhookDeliveryRecord): void | Promise<void>;
  get(id: string, scope: PluginTenantScope): (WebhookDeliveryRecord | undefined) | Promise<WebhookDeliveryRecord | undefined>;
  /** `filter.tenant` (or legacy `filter.tenantId`) is required — never all tenants. */
  list(filter: WebhookDeliveryFilter): WebhookDeliveryRecord[] | Promise<WebhookDeliveryRecord[]>;
  clear(scope: PluginTenantScope): void | Promise<void>;
}

export interface WebhookEndpointStore {
  list(scope: PluginTenantScope): WebhookEndpoint[] | Promise<WebhookEndpoint[]>;
  get(id: string, scope: PluginTenantScope): (WebhookEndpoint | undefined) | Promise<WebhookEndpoint | undefined>;
  /**
   * Registers an endpoint. Re-registering the same id under the same
   * tenant updates it (idempotent operator seeding); under another
   * tenant it throws `PluginTenantConflictError`. When `scope` is given
   * (plugin routes) the endpoint's tenant must belong to it.
   */
  register(endpoint: WebhookEndpoint, scope?: PluginTenantScope): WebhookEndpoint | Promise<WebhookEndpoint>;
  update(id: string, updates: Partial<WebhookEndpoint>, scope: PluginTenantScope): (WebhookEndpoint | undefined) | Promise<WebhookEndpoint | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
}

export function createMemoryOutboxStore(): OutboxStore & { entries: OutboxRecord[] } {
  const entries: OutboxRecord[] = [];
  return tagMemoryStore({
    entries,
    record(entry) {
      entries.push(entry);
      return entry;
    },
    listDue(limit = 50) {
      const now = new Date().toISOString();
      return entries
        .filter((e) => e.status === "pending" && (!e.nextRetryAt || e.nextRetryAt <= now))
        .slice(0, limit);
    },
    updateStatus(id, patch) {
      const entry = entries.find((e) => e.id === id);
      if (entry) Object.assign(entry, patch, { updatedAt: new Date().toISOString() });
    },
    get(id) {
      return entries.find((e) => e.id === id);
    },
    claim(id, attempt) {
      const entry = entries.find((e) => e.id === id);
      if (!entry) return false;
      if (entry.status !== "pending" && entry.status !== "processing") return false;
      if ((entry.attempts ?? 0) >= attempt) return false;
      entry.status = "processing";
      entry.attempts = attempt;
      entry.updatedAt = new Date().toISOString();
      return true;
    },
    claimPending(id) {
      const entry = entries.find((e) => e.id === id);
      if (!entry || entry.status !== "pending") return false;
      entry.status = "processing";
      entry.lastError = null;
      entry.nextRetryAt = null;
      entry.updatedAt = new Date().toISOString();
      return true;
    },
    resetClaim(id, expectedAttempts) {
      const entry = entries.find((e) => e.id === id);
      if (!entry || entry.status !== "processing") return false;
      if ((entry.attempts ?? 0) !== expectedAttempts) return false;
      entry.attempts = 0;
      entry.nextRetryAt = null;
      entry.updatedAt = new Date().toISOString();
      return true;
    },
    listByStatus(status, limit = 50) {
      return entries.filter((e) => e.status === status).slice(0, limit);
    },
    clear(scope) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (tenantScopeMatches(scope, entries[i]!.tenantId)) entries.splice(i, 1);
      }
    },
  }, "webhooks.outbox-store");
}

export function createMemoryDeliveryStore(maxLogSize = 500): DeliveryStore & { deliveries: WebhookDeliveryRecord[] } {
  const deliveries: WebhookDeliveryRecord[] = [];
  return tagMemoryStore({
    deliveries,
    record(delivery) {
      deliveries.unshift(delivery);
      if (deliveries.length > maxLogSize) deliveries.length = maxLogSize;
    },
    get(id, scope) {
      const delivery = deliveries.find((d) => d.id === id);
      return delivery && tenantScopeMatches(scope, delivery.tenantId) ? delivery : undefined;
    },
    list(filter) {
      const scope = normalizeTenantScope(filter?.tenant ?? filter?.tenantId);
      // No scope = no deliveries. Listing is never all-tenants (C4).
      let result = scope
        ? deliveries.filter((d) => tenantScopeMatches(scope, d.tenantId))
        : [];
      if (filter?.endpointUrl) result = result.filter((d) => d.endpointUrl === filter.endpointUrl);
      if (filter?.event) result = result.filter((d) => d.event === filter.event);
      if (filter?.status === "success") {
        result = result.filter((d) => !d.error && d.statusCode !== null && d.statusCode !== undefined && d.statusCode >= 200 && d.statusCode < 300);
      } else if (filter?.status === "failure") {
        result = result.filter((d) => Boolean(d.error) || d.statusCode === null || d.statusCode === undefined || d.statusCode < 200 || d.statusCode >= 300);
      }
      if (filter?.limit && filter.limit > 0) result = result.slice(0, filter.limit);
      return result;
    },
    clear(scope) {
      for (let i = deliveries.length - 1; i >= 0; i--) {
        if (tenantScopeMatches(scope, deliveries[i]!.tenantId)) deliveries.splice(i, 1);
      }
    },
  }, "webhooks.delivery-store");
}

export function createMemoryWebhookEndpointStore(initial: WebhookEndpoint[] = []): WebhookEndpointStore & { endpoints: Map<string, WebhookEndpoint> } {
  const endpoints = new Map<string, WebhookEndpoint>();
  for (const ep of initial) endpoints.set(ep.id, { ...ep });
  return tagMemoryStore({
    endpoints,
    list(scope) {
      return Array.from(endpoints.values()).filter((ep) =>
        tenantScopeMatches(scope, ep.tenantId)
      );
    },
    get(id, scope) {
      const endpoint = endpoints.get(id);
      return endpoint && tenantScopeMatches(scope, endpoint.tenantId) ? endpoint : undefined;
    },
    register(endpoint, scope) {
      const item: WebhookEndpoint = {
        ...endpoint,
        id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        events: endpoint.events?.length ? endpoint.events : ["*"],
        enabled: endpoint.enabled !== false,
        createdAt: endpoint.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const existing = endpoints.get(item.id);
      // Cross-tenant id reuse is a 409, never an overwrite (C4).
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      if (existing) item.createdAt = existing.createdAt ?? item.createdAt;
      endpoints.set(item.id, item);
      return item;
    },
    update(id, updates, scope) {
      const existing = endpoints.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated: WebhookEndpoint = {
        ...existing,
        ...updates,
        id: existing.id,
        tenantId: existing.tenantId,
        updatedAt: new Date().toISOString(),
      };
      endpoints.set(id, updated);
      return updated;
    },
    delete(id, scope) {
      const existing = endpoints.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      return endpoints.delete(id);
    },
  }, "webhooks.endpoint-store");
}
