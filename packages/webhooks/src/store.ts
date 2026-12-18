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

export interface OutboxStore {
  record(entry: OutboxRecord): OutboxRecord | Promise<OutboxRecord>;
  /**
   * Rebind a store to the mutation's active database transaction when the
   * backing adapter is Drizzle. Other ports do not require this optional seam.
   */
  inTransaction?(tx: any): OutboxStore;
  /**
   * Builds (does not execute) the insert statement for an entry, bound
   * to the mutation's db, so the kernel can enlist it in the same
   * atomic driver batch (P0.2 / H23). Stores without this (memory) are
   * deferred to after-commit by the plugin.
   */
  enlistStatement?(entry: OutboxRecord, tx: any): any;
  /** Pending entries whose nextRetryAt is due (or never set). System/dispatch path. */
  listDue?(limit?: number): OutboxRecord[] | Promise<OutboxRecord[]>;
  updateStatus?(
    id: string,
    patch: { status: string; attempts?: number; lastError?: string | null; nextRetryAt?: string | null }
  ): void | Promise<void>;
  clear?(scope: PluginTenantScope): void | Promise<void>;
}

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
      if (entry) Object.assign(entry, patch);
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
