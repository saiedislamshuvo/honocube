/**
 * Persistence ports for the webhook package (RFC 0002 §3.1): outbox rows,
 * delivery log, and the endpoint registry. Memory adapters for tests/demos;
 * the Drizzle adapters live in `./drizzle.js`. No schema is imposed — the
 * optional table factories in `./schema/*` define the canonical row shapes.
 */

import type {
  OutboxRecord,
  WebhookDeliveryRecord,
  WebhookEndpoint,
  WebhookDeliveryFilter,
} from "@honocube/contracts";

export interface OutboxStore {
  record(entry: OutboxRecord): OutboxRecord | Promise<OutboxRecord>;
  /**
   * Rebind a store to the mutation's active database transaction when the
   * backing adapter is Drizzle. Other ports do not require this optional seam.
   */
  inTransaction?(tx: any): OutboxStore;
  /** Pending entries whose nextRetryAt is due (or never set). */
  listDue?(limit?: number): OutboxRecord[] | Promise<OutboxRecord[]>;
  updateStatus?(
    id: string,
    patch: { status: string; attempts?: number; lastError?: string | null; nextRetryAt?: string | null }
  ): void | Promise<void>;
  clear?(): void | Promise<void>;
}

export interface DeliveryStore {
  record(delivery: WebhookDeliveryRecord): void | Promise<void>;
  get(id: string): (WebhookDeliveryRecord | undefined) | Promise<WebhookDeliveryRecord | undefined>;
  list(filter?: WebhookDeliveryFilter): WebhookDeliveryRecord[] | Promise<WebhookDeliveryRecord[]>;
  clear(): void | Promise<void>;
}

export interface WebhookEndpointStore {
  list(tenantId?: string): WebhookEndpoint[] | Promise<WebhookEndpoint[]>;
  get(id: string): (WebhookEndpoint | undefined) | Promise<WebhookEndpoint | undefined>;
  register(endpoint: WebhookEndpoint): WebhookEndpoint | Promise<WebhookEndpoint>;
  update(id: string, updates: Partial<WebhookEndpoint>): (WebhookEndpoint | undefined) | Promise<WebhookEndpoint | undefined>;
  delete(id: string): boolean | Promise<boolean>;
}

export function createMemoryOutboxStore(): OutboxStore & { entries: OutboxRecord[] } {
  const entries: OutboxRecord[] = [];
  return {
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
    clear() {
      entries.length = 0;
    },
  };
}

export function createMemoryDeliveryStore(maxLogSize = 500): DeliveryStore & { deliveries: WebhookDeliveryRecord[] } {
  const deliveries: WebhookDeliveryRecord[] = [];
  return {
    deliveries,
    record(delivery) {
      deliveries.unshift(delivery);
      if (deliveries.length > maxLogSize) deliveries.length = maxLogSize;
    },
    get(id) {
      return deliveries.find((d) => d.id === id);
    },
    list(filter) {
      let result = deliveries;
      if (filter?.tenantId) {
        result = result.filter((d: any) => !d.tenantId || d.tenantId === filter.tenantId);
      }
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
    clear() {
      deliveries.length = 0;
    },
  };
}

export function createMemoryWebhookEndpointStore(initial: WebhookEndpoint[] = []): WebhookEndpointStore & { endpoints: Map<string, WebhookEndpoint> } {
  const endpoints = new Map<string, WebhookEndpoint>();
  for (const ep of initial) endpoints.set(ep.id, { ...ep });
  return {
    endpoints,
    list(tenantId) {
      const all = Array.from(endpoints.values());
      if (!tenantId) return all;
      return all.filter((ep) => !ep.tenantId || ep.tenantId === tenantId);
    },
    get(id) {
      return endpoints.get(id);
    },
    register(endpoint) {
      const item: WebhookEndpoint = {
        ...endpoint,
        id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        events: endpoint.events?.length ? endpoint.events : ["*"],
        enabled: endpoint.enabled !== false,
        createdAt: endpoint.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      endpoints.set(item.id, item);
      return item;
    },
    update(id, updates) {
      const existing = endpoints.get(id);
      if (!existing) return undefined;
      const updated: WebhookEndpoint = { ...existing, ...updates, id: existing.id, updatedAt: new Date().toISOString() };
      endpoints.set(id, updated);
      return updated;
    },
    delete(id) {
      return endpoints.delete(id);
    },
  };
}
