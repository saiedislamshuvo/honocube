/**
 * Webhook contracts — one endpoint type for the outbox pipeline and the
 * runtime registry, plus the stateless signing/matching utilities. The
 * manager and delivery pipeline live in `@honocube/api`.
 */

import type { OutboxRecord } from "./outbox.js";
import { toJsonSafe } from "./outbox.js";
import type { OutboundUrlOptions } from "./outbound-url.js";
import type { PluginTenantScope, PluginTenancyOptions } from "./plugin-tenant.js";

export type { OutboundUrlOptions } from "./outbound-url.js";

export interface VerifyWebhookSignatureOptions {
  /**
   * Maximum allowed timestamp drift in seconds. Defaults to 300.
   * Set to 0 or Infinity to disable timestamp check.
   */
  toleranceSeconds?: number;

  /**
   * Current timestamp in seconds (defaults to Math.floor(Date.now() / 1000)).
   */
  now?: number;
}

export interface VerifyWebhookSignatureResult {
  valid: boolean;
  reason?:
    | "MISSING_HEADER"
    | "MALFORMED_HEADER"
    | "MISSING_SIGNATURE"
    | "MISSING_TIMESTAMP"
    | "TIMESTAMP_EXPIRED"
    | "INVALID_SIGNATURE";
  timestamp?: number;
  signature?: string;
}

/**
 * Generates a webhook signing secret (default prefix `whsec_`).
 */
export function generateWebhookSecret(prefix = "whsec_"): string {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return (
      prefix +
      Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    );
  }
  return prefix + Math.random().toString(36).substring(2) + Date.now().toString(36);
}

/**
 * Signs a webhook payload using HMAC-SHA256 and returns a standard signature header string:
 * `t=<timestamp>,v1=<hex_signature>`.
 */
export async function signWebhookPayload(
  payload: any,
  secret: string,
  timestamp?: number
): Promise<string> {
  const ts = timestamp ?? Math.floor(Date.now() / 1000);
  const payloadString = typeof payload === "string" ? payload : JSON.stringify(toJsonSafe(payload));
  const signedPayload = `${ts}.${payloadString}`;

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is not available in the current environment.");
  }

  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signatureBuffer = await subtle.sign(
    "HMAC",
    key,
    encoder.encode(signedPayload)
  );

  const signatureHex = Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return `t=${ts},v1=${signatureHex}`;
}

/**
 * Verifies an incoming webhook request's HMAC-SHA256 signature against the expected payload and secret.
 * Supports tolerance windows to prevent replay attacks.
 */
export async function verifyWebhookSignature(
  payload: any,
  signatureHeader: string | null | undefined,
  secret: string,
  options?: VerifyWebhookSignatureOptions
): Promise<VerifyWebhookSignatureResult> {
  if (!signatureHeader || typeof signatureHeader !== "string") {
    return { valid: false, reason: "MISSING_HEADER" };
  }

  const parts = signatureHeader.split(",");
  let timestampStr: string | undefined;
  const signatures: string[] = [];

  for (const part of parts) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === "t" && val) timestampStr = val;
    if (key === "v1" && val) signatures.push(val);
  }

  if (!timestampStr) {
    return { valid: false, reason: "MISSING_TIMESTAMP" };
  }

  const timestamp = parseInt(timestampStr, 10);
  if (Number.isNaN(timestamp)) {
    return { valid: false, reason: "MALFORMED_HEADER" };
  }

  if (signatures.length === 0) {
    return { valid: false, reason: "MISSING_SIGNATURE", timestamp };
  }

  const tolerance = options?.toleranceSeconds ?? 300;
  const now = options?.now ?? Math.floor(Date.now() / 1000);

  if (tolerance > 0 && Math.abs(now - timestamp) > tolerance) {
    return { valid: false, reason: "TIMESTAMP_EXPIRED", timestamp };
  }

  const payloadString = typeof payload === "string" ? payload : JSON.stringify(toJsonSafe(payload));
  const signedPayload = `${timestamp}.${payloadString}`;

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is not available in the current environment.");
  }

  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const dataBytes = encoder.encode(signedPayload);

  for (const sigHex of signatures) {
    if (sigHex.length % 2 !== 0) continue;
    const match = sigHex.match(/.{1,2}/g);
    if (!match) continue;
    const sigBytes = new Uint8Array(match.map((byte) => parseInt(byte, 16)));
    try {
      const isValid = await subtle.verify("HMAC", key, sigBytes, dataBytes);
      if (isValid) {
        return { valid: true, timestamp, signature: sigHex };
      }
    } catch {
      // Ignore format errors on individual signatures and continue
    }
  }

  return { valid: false, reason: "INVALID_SIGNATURE", timestamp };
}

/**
 * Determines whether a webhook endpoint subscription matches an event.
 */
export function isWebhookEventMatch(
  subscribedEvents: string[] | undefined,
  resource: string,
  event: string
): boolean {
  if (!subscribedEvents || subscribedEvents.length === 0 || subscribedEvents.includes("*")) {
    return true;
  }
  const qualifiedEvent = `${resource}.${event}`;
  const resourceWildcard = `${resource}.*`;
  return (
    subscribedEvents.includes(qualifiedEvent) ||
    subscribedEvents.includes(resourceWildcard) ||
    subscribedEvents.includes(event)
  );
}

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

  /**
   * Tenant this endpoint belongs to (C4). Dispatch matches it against
   * the event tenant by equality — an unstamped endpoint is not a
   * global endpoint and receives no tenant's events.
   */
  tenantId?: string;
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
}

export interface WebhookDeliveryRecord {
  id: string;
  /**
   * Tenant the delivery belongs to (endpoint/record tenant, C4).
   * Populated on every dispatch; delivery reads/clears are scoped by it.
   * Legacy records without it are visible only in single/system scope.
   */
  tenantId?: string | null;
  outboxId?: string;
  endpointUrl: string;
  event: string;
  attempt: number;
  statusCode?: number | null;
  durationMs: number;
  error?: string | null;
  requestHeaders?: Record<string, string>;
  requestPayload?: any;
  /** Response body prefix, capped by the outbound policy — never the full body. */
  responseBody?: string | null;
  timestamp: string;
}

export interface WebhookDeliveryFilter {
  endpointUrl?: string;
  event?: string;
  status?: "all" | "success" | "failure";
  limit?: number;
  /**
   * Required tenant scope (C4): deliveries are never listed across
   * tenants. A bare tenant id string is accepted and normalized to a
   * strict scope; `tenantId` is the legacy spelling of the same thing.
   */
  tenant?: PluginTenantScope;
  tenantId?: string;
}

export interface WebhookManagerOptions {
  initialEndpoints?: WebhookEndpoint[];
  maxLogSize?: number;
  eventBus?: any;
  fetchFn?: typeof fetch;
  maxAttempts?: number;
  retryBackoffMs?: number;
  /**
   * Operator-owned SSRF egress policy for every dispatch (https-only by
   * default, private/reserved destinations denied, optional host
   * allowlist / DNS resolver port, timeout and response-body cap).
   * Deliberately not part of the tenant-registerable endpoint shape.
   */
  outbound?: OutboundUrlOptions;
  /**
   * Tenant isolation mode (C4). Default multi: endpoints must carry a
   * `tenantId` and only receive that tenant's events — there are no
   * global endpoints. `{ mode: "single" }` is the explicit
   * single-tenant opt-out (one bucket, legacy unstamped endpoints).
   */
  tenancy?: PluginTenancyOptions;
}

export interface WebhookManager {
  // Scope arguments are optional on this trusted in-process facade:
  // omitted means the explicit system scope (operator code). Plugin
  // routes always pass the caller's tenant scope.
  getEndpoints: (scope?: PluginTenantScope | string) => WebhookEndpoint[];
  getEndpoint: (id: string, scope?: PluginTenantScope) => WebhookEndpoint | undefined;
  registerEndpoint: (endpoint: WebhookEndpoint) => WebhookEndpoint;
  updateEndpoint: (id: string, updates: Partial<WebhookEndpoint>, scope?: PluginTenantScope) => WebhookEndpoint | undefined;
  deleteEndpoint: (id: string, scope?: PluginTenantScope) => boolean;
  getDeliveries: (filter: WebhookDeliveryFilter) => WebhookDeliveryRecord[];
  getDelivery: (id: string, scope?: PluginTenantScope) => WebhookDeliveryRecord | undefined;
  recordDelivery: (delivery: WebhookDeliveryRecord) => void;
  clearDeliveries: (scope?: PluginTenantScope) => void;
  testEndpoint: (
    endpoint: Partial<WebhookEndpoint> & { url: string; secret: string },
    eventName?: string,
    payload?: any,
    scope?: PluginTenantScope
  ) => Promise<WebhookDeliveryRecord>;
  retryDelivery: (deliveryId: string, scope?: PluginTenantScope) => Promise<WebhookDeliveryRecord | null>;
  dispatch: (event: {
    event: string;
    resource?: string;
    recordId?: string | number;
    payload?: any;
    tenantId?: string;
  }) => Promise<WebhookDeliveryRecord[]>;
}
