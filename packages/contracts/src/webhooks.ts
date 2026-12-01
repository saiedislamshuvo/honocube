/**
 * Webhook contracts — one endpoint type for the outbox pipeline and the
 * runtime registry. Implementations live in `@honocube/api`.
 */

import type { OutboxRecord } from "./outbox.js";

export interface WebhookEndpointConfig {
  /**
   * Webhook subscriber destination URL.
   */
  url: string;

  /**
   * Cryptographic secret key used to compute the HMAC-SHA256 signature.
   */
  secret: string;

  /**
   * Events to subscribe to. Supports exact matches ("orders.create", "orders.transition"),
   * wildcards ("orders.*", "*"), or bare action names ("create", "update").
   * Defaults to ["*"] (all events).
   */
  events?: string[];

  /**
   * Optional custom HTTP headers to include with the webhook POST request.
   */
  headers?: Record<string, string>;

  /**
   * Optional synchronous or asynchronous predicate filter. If returns false, delivery is skipped.
   */
  filter?: (record: OutboxRecord) => boolean | Promise<boolean>;

  /**
   * Whether this endpoint is temporarily disabled.
   */
  disabled?: boolean;
}

/**
 * A registered webhook endpoint: the dispatch configuration plus registry
 * metadata. This is the single endpoint type for both the outbox pipeline
 * (via `toWebhookEndpointConfig`) and the runtime endpoint registry.
 */
export interface WebhookEndpoint extends WebhookEndpointConfig {
  /**
   * Stable registry identifier.
   */
  id: string;

  /**
   * Human-readable label.
   */
  name?: string;

  description?: string;

  /**
   * Registry-level enabled flag (inverse of `WebhookEndpointConfig.disabled`,
   * which is the dispatch-level view).
   */
  enabled: boolean;

  createdAt?: string;
  updatedAt?: string;
  tenantId?: string;
}

export interface WebhookDeliveryRecord {
  id: string;
  outboxId?: string;
  endpointUrl: string;
  event: string;
  attempt: number;
  statusCode?: number | null;
  durationMs: number;
  error?: string | null;
  requestHeaders?: Record<string, string>;
  requestPayload?: any;
  responseBody?: string | null;
  timestamp: string;
}

export interface WebhookDeliveryFilter {
  endpointUrl?: string;
  event?: string;
  status?: "all" | "success" | "failure";
  limit?: number;
  tenantId?: string;
}

export interface WebhookManagerOptions {
  initialEndpoints?: WebhookEndpoint[];
  maxLogSize?: number;
  eventBus?: any;
  fetchFn?: typeof fetch;
  maxAttempts?: number;
  retryBackoffMs?: number;
}

export interface WebhookManager {
  getEndpoints: (tenantId?: string) => WebhookEndpoint[];
  getEndpoint: (id: string) => WebhookEndpoint | undefined;
  registerEndpoint: (endpoint: WebhookEndpoint) => WebhookEndpoint;
  updateEndpoint: (id: string, updates: Partial<WebhookEndpoint>) => WebhookEndpoint | undefined;
  deleteEndpoint: (id: string) => boolean;
  getDeliveries: (filter?: WebhookDeliveryFilter) => WebhookDeliveryRecord[];
  getDelivery: (id: string) => WebhookDeliveryRecord | undefined;
  recordDelivery: (delivery: WebhookDeliveryRecord) => void;
  clearDeliveries: () => void;
  testEndpoint: (
    endpoint: Partial<WebhookEndpoint> & { url: string; secret: string },
    eventName?: string,
    payload?: any
  ) => Promise<WebhookDeliveryRecord>;
  retryDelivery: (deliveryId: string) => Promise<WebhookDeliveryRecord | null>;
  dispatch: (event: {
    event: string;
    resource?: string;
    recordId?: string | number;
    payload?: any;
    tenantId?: string;
  }) => Promise<WebhookDeliveryRecord[]>;
}
