import {
  isWebhookEventMatch,
  validateOutboundUrl,
  tenantScopeMatches,
  tenantIdsEqual,
  normalizeTenantScope,
  scopeForEventTenant,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  SYSTEM_TENANT_SCOPE,
} from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import type { PluginTenantScope } from "@honocube/contracts";
import {
  dispatchSingleWebhook,
  toWebhookEndpointConfig,
} from "./pipeline.js";
import type {
  WebhookDeliveryRecord,
  WebhookEndpoint,
  OutboxRecord,
} from "@honocube/contracts";

export type {
  WebhookDeliveryFilter,
  WebhookManagerOptions,
  WebhookManager,
} from "@honocube/contracts";

import type {
  WebhookDeliveryFilter,
  WebhookManagerOptions,
  WebhookManager,
} from "@honocube/contracts";

export { generateWebhookSecret } from "@honocube/contracts";

export function createWebhookManager(
  options: WebhookManagerOptions = {}
): WebhookManager {
  const endpoints = new Map<string, WebhookEndpoint>();
  const deliveries: WebhookDeliveryRecord[] = [];
  const maxLogSize = options.maxLogSize ?? 500;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  // Initialize seed endpoints. Operator configuration is validated
  // against the egress policy at boot (fail fast, C3) and tenant-stamped
  // (C4): in multi mode an unstamped endpoint is rejected — there are
  // no global endpoints; single mode maps it to the bucket.
  const stampTenant = (ep: WebhookEndpoint): WebhookEndpoint => {
    if (ep.tenantId) return ep;
    if (options.tenancy?.mode === "single") {
      return { ...ep, tenantId: scopeForEventTenant(undefined, options.tenancy)!.tenantId };
    }
    throw new Error(
      `Webhook endpoint "${ep.id}" has no tenantId. ` +
        'Set tenantId per endpoint, or opt into single-tenant mode with tenancy: { mode: "single" }.'
    );
  };
  if (options.initialEndpoints) {
    for (const ep of options.initialEndpoints) {
      validateOutboundUrl(ep.url, options.outbound);
      const stamped = stampTenant({ ...ep });
      endpoints.set(stamped.id, stamped);
    }
  }

  // Trusted in-process facade: omitted scope = explicit system scope.
  // Plugin routes never call the manager; they use scoped stores.
  const getEndpoints = (scope?: PluginTenantScope | string): WebhookEndpoint[] => {
    const normalized = normalizeTenantScope(scope) ?? SYSTEM_TENANT_SCOPE;
    return Array.from(endpoints.values()).filter((ep) =>
      tenantScopeMatches(normalized, ep.tenantId)
    );
  };

  const getEndpoint = (id: string, scope: PluginTenantScope = SYSTEM_TENANT_SCOPE): WebhookEndpoint | undefined => {
    const endpoint = endpoints.get(id);
    return endpoint && tenantScopeMatches(scope, endpoint.tenantId) ? endpoint : undefined;
  };

  const registerEndpoint = (endpoint: WebhookEndpoint): WebhookEndpoint => {
    validateOutboundUrl(endpoint.url, options.outbound);
    const item: WebhookEndpoint = stampTenant({
      ...endpoint,
      id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      events: endpoint.events?.length ? endpoint.events : ["*"],
      enabled: endpoint.enabled !== false,
      createdAt: endpoint.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const existing = endpoints.get(item.id);
    assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId);
    if (existing) item.createdAt = existing.createdAt ?? item.createdAt;
    endpoints.set(item.id, item);
    return item;
  };

  const updateEndpoint = (
    id: string,
    updates: Partial<WebhookEndpoint>,
    scope: PluginTenantScope = SYSTEM_TENANT_SCOPE
  ): WebhookEndpoint | undefined => {
    const existing = endpoints.get(id);
    if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
    assertTenantImmutable(existing.tenantId, updates.tenantId);
    if (updates.url !== undefined) validateOutboundUrl(updates.url, options.outbound);

    const updated: WebhookEndpoint = {
      ...existing,
      ...updates,
      id: existing.id, // ID is immutable
      tenantId: existing.tenantId, // Tenant is immutable (C4)
      updatedAt: new Date().toISOString(),
    };
    endpoints.set(id, updated);
    return updated;
  };

  const deleteEndpoint = (id: string, scope: PluginTenantScope = SYSTEM_TENANT_SCOPE): boolean => {
    const existing = endpoints.get(id);
    if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
    return endpoints.delete(id);
  };

  const recordDelivery = (delivery: WebhookDeliveryRecord) => {
    deliveries.unshift(delivery);
    if (deliveries.length > maxLogSize) {
      deliveries.length = maxLogSize;
    }
  };

  const getDeliveries = (filter: WebhookDeliveryFilter): WebhookDeliveryRecord[] => {
    const scope = normalizeTenantScope(filter?.tenant ?? filter?.tenantId);
    if (!scope) return []; // No scope = no deliveries, never all tenants (C4).
    let result = deliveries.filter((d) => tenantScopeMatches(scope, d.tenantId));

    if (filter?.endpointUrl) {
      result = result.filter((d) => d.endpointUrl === filter.endpointUrl);
    }

    if (filter?.event) {
      result = result.filter((d) => d.event === filter.event);
    }

    if (filter?.status && filter.status !== "all") {
      if (filter.status === "success") {
        result = result.filter(
          (d) =>
            !d.error &&
            d.statusCode !== null &&
            d.statusCode !== undefined &&
            d.statusCode >= 200 &&
            d.statusCode < 300
        );
      } else if (filter.status === "failure") {
        result = result.filter(
          (d) =>
            Boolean(d.error) ||
            d.statusCode === null ||
            d.statusCode === undefined ||
            d.statusCode < 200 ||
            d.statusCode >= 300
        );
      }
    }

    if (filter?.limit && filter.limit > 0) {
      result = result.slice(0, filter.limit);
    }

    return result;
  };

  const getDelivery = (id: string, scope: PluginTenantScope = SYSTEM_TENANT_SCOPE): WebhookDeliveryRecord | undefined => {
    const delivery = deliveries.find((d) => d.id === id);
    return delivery && tenantScopeMatches(scope, delivery.tenantId) ? delivery : undefined;
  };

  const clearDeliveries = (scope: PluginTenantScope = SYSTEM_TENANT_SCOPE) => {
    for (let i = deliveries.length - 1; i >= 0; i--) {
      if (tenantScopeMatches(scope, deliveries[i]!.tenantId)) deliveries.splice(i, 1);
    }
  };

  const testEndpoint = async (
    endpoint: Partial<WebhookEndpoint> & { url: string; secret: string },
    eventName = "ping",
    payload?: any,
    scope?: PluginTenantScope
  ): Promise<WebhookDeliveryRecord> => {
    const tenantId =
      scope && scope.mode !== "system"
        ? scope.tenantId
        : endpoint.tenantId ??
          (options.tenancy?.mode === "single"
            ? scopeForEventTenant(undefined, options.tenancy)!.tenantId
            : undefined);
    const simulatedOutboxRecord: OutboxRecord = {
      id: `test_${Date.now()}`,
      resource: "system",
      recordId: "test_ping",
      event: eventName as any,
      payload: payload ?? {
        event: eventName,
        message: "HonoCube Webhook Test Ping",
        timestamp: new Date().toISOString(),
      },
      tenantId: tenantId ?? null,
      status: "pending",
      attempts: 0,
      createdAt: new Date().toISOString(),
    };

    const config = toWebhookEndpointConfig({
      id: endpoint.id || "transient",
      tenantId,
      url: endpoint.url,
      secret: endpoint.secret,
      events: endpoint.events ?? ["*"],
      headers: endpoint.headers,
      enabled: true,
    });

    const delivery = await dispatchSingleWebhook(config, simulatedOutboxRecord, {
      fetchFn,
      outbound: options.outbound,
    });

    recordDelivery(delivery);
    return delivery;
  };

  const retryDelivery = async (
    deliveryId: string,
    scope: PluginTenantScope = SYSTEM_TENANT_SCOPE
  ): Promise<WebhookDeliveryRecord | null> => {
    const pastDelivery = getDelivery(deliveryId, scope);
    if (!pastDelivery) return null;

    // Look for matching registered endpoint (same tenant only) or reconstruct config
    let endpoint = Array.from(endpoints.values()).find(
      (ep) => ep.url === pastDelivery.endpointUrl && tenantIdsEqual(ep.tenantId, pastDelivery.tenantId)
    );

    if (!endpoint) {
      endpoint = {
        id: "transient",
        url: pastDelivery.endpointUrl,
        secret: "whsec_fallback",
        events: ["*"],
        enabled: true,
      };
    }

    const retryOutboxRecord: OutboxRecord = {
      id: pastDelivery.outboxId || `retry_${Date.now()}`,
      resource:
        (pastDelivery.event.includes(".")
          ? pastDelivery.event.split(".")[0]
          : "unknown") || "unknown",
      recordId: "retry",
      event: pastDelivery.event as any,
      payload: pastDelivery.requestPayload ?? {},
      tenantId: pastDelivery.tenantId ?? null,
      status: "pending",
      attempts: pastDelivery.attempt,
      createdAt: pastDelivery.timestamp || new Date().toISOString(),
    };

    const config = toWebhookEndpointConfig({
      ...endpoint,
      headers: {
        ...(pastDelivery.requestHeaders || {}),
        ...(endpoint.headers || {}),
      },
    });

    const newDelivery = await dispatchSingleWebhook(config, retryOutboxRecord, {
      fetchFn,
      outbound: options.outbound,
    });

    recordDelivery(newDelivery);
    return newDelivery;
  };

  const dispatch = async (event: {
    event: string;
    resource?: string;
    recordId?: string | number;
    payload?: any;
    tenantId?: string;
  }): Promise<WebhookDeliveryRecord[]> => {
    const res = (event.resource || (event.event.includes(".") ? event.event.split(".")[0] : "*")) || "*";
    const ev = (event.event.includes(".") ? event.event.split(".")[1] : event.event) || "*";

    const eventTenantId =
      event.tenantId ??
      (options.tenancy?.mode === "single"
        ? scopeForEventTenant(undefined, options.tenancy)!.tenantId
        : undefined);
    const matching = Array.from(endpoints.values()).filter(
      (ep) =>
        ep.enabled &&
        // Tenant equality (C4/H7): no global endpoints, and a tenant
        // endpoint never receives a tenant-less event.
        tenantIdsEqual(ep.tenantId, eventTenantId) &&
        isWebhookEventMatch(ep.events, res, ev)
    );

    if (matching.length === 0) return [];

    const outboxRecord: OutboxRecord = {
      id: `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      resource: res,
      recordId: event.recordId ?? "unknown",
      event: event.event as any,
      payload: event.payload ?? {},
      tenantId: eventTenantId ?? null,
      status: "pending",
      attempts: 0,
      createdAt: new Date().toISOString(),
    };

    const results: WebhookDeliveryRecord[] = [];

    for (const ep of matching) {
      const delivery = await dispatchSingleWebhook(
        toWebhookEndpointConfig(ep),
        outboxRecord,
        { fetchFn, outbound: options.outbound }
      );

      recordDelivery(delivery);
      results.push(delivery);
    }

    return results;
  };

  // Wire up to EventBus if provided
  if (options.eventBus) {
    options.eventBus.subscribe("*", (realtimeEvent: any) => {
      // Avoid recursive loops
      if (realtimeEvent.resource === "system" && realtimeEvent.type === "webhook") {
        return;
      }
      const recordId =
        realtimeEvent.ids && realtimeEvent.ids.length === 1
          ? realtimeEvent.ids[0]
          : (realtimeEvent.data as any)?.id ?? "unknown";

      void dispatch({
        event: `${realtimeEvent.resource}.${realtimeEvent.type}`,
        resource: realtimeEvent.resource,
        recordId,
        payload: realtimeEvent.data ?? realtimeEvent,
        tenantId: realtimeEvent.tenantId,
      });
    });
  }

  return tagMemoryStore({
    getEndpoints,
    getEndpoint,
    registerEndpoint,
    updateEndpoint,
    deleteEndpoint,
    getDeliveries,
    getDelivery,
    recordDelivery,
    clearDeliveries,
    testEndpoint,
    retryDelivery,
    dispatch,
  }, "webhooks.manager");
}
