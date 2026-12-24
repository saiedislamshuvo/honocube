import type {
  OutboxRecord,
  OutboxStatus,
  WebhookEndpoint,
  WebhookEndpointConfig,
  WebhookDeliveryRecord,
  OutboundUrlOptions,
} from "@honocube/contracts";

/**
 * Maps a registered endpoint (`WebhookEndpoint`) to the dispatch configuration
 * (`WebhookEndpointConfig`). The one conversion between the registry view and
 * the dispatch view — the inverse of the `enabled`/`disabled` split.
 */
export function toWebhookEndpointConfig(
  endpoint: WebhookEndpoint
): WebhookEndpointConfig {
  return {
    url: endpoint.url,
    secret: endpoint.secret,
    events: endpoint.events,
    headers: endpoint.headers,
    filter: endpoint.filter,
    disabled: endpoint.disabled ?? !endpoint.enabled,
    tenantId: endpoint.tenantId,
  };
}

/**
 * Converts static config endpoints into registry entries (the seed direction
 * of `toWebhookEndpointConfig`). One mapping for all registry seeding.
 */
export function seedWebhookEndpoints(
  endpoints: WebhookEndpointConfig[]
): WebhookEndpoint[] {
  return endpoints.map((ep, idx) => {
    const anyEp = ep as any;
    return {
      id: anyEp.id || `wh_${idx + 1}`,
      name: anyEp.name,
      description: anyEp.description,
      url: ep.url,
      secret: ep.secret,
      events: ep.events?.length ? ep.events : ["*"],
      headers: ep.headers,
      filter: ep.filter,
      disabled: ep.disabled,
      enabled: !ep.disabled,
      tenantId: anyEp.tenantId,
    };
  });
}

// Stateless signing/matching primitives live in @honocube/contracts — the
// delivery pipeline below is the only place that composes them.
import {
  signWebhookPayload,
  isWebhookEventMatch,
  toJsonSafe,
  guardedFetch,
  OutboundUrlError,
  tenantIdsEqual,
} from "@honocube/contracts";


/**
 * Computes exponential backoff with an upper bound limit.
 */
export function calculateRetryBackoff(
  attempt: number,
  baseBackoffMs = 1000,
  maxBackoffMs = 3600000
): number {
  const delay = baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(delay, maxBackoffMs);
}

export interface DispatchWebhookOptions {
  fetchFn?: typeof fetch;
  timestamp?: number;
  /**
   * Operator-owned SSRF egress policy (C3). Defaults: https only,
   * private/reserved destinations denied, 10s timeout, response body
   * capped at 8 KiB, redirects re-validated. Endpoint registrants
   * cannot widen this.
   */
  outbound?: OutboundUrlOptions;
}

/**
 * Headers a registrant may never set: the signature/event/delivery
 * headers are applied last by the dispatcher, and Host/Content-Length/
 * hop-by-hop headers belong to the transport.
 */
const RESERVED_WEBHOOK_HEADERS = new Set([
  "x-honocube-signature",
  "x-honocube-event",
  "x-honocube-delivery",
  "host",
  "content-length",
  "content-type",
  "connection",
  "transfer-encoding",
  "keep-alive",
  "te",
  "trailer",
  "upgrade",
]);

export function buildWebhookHeaders(
  endpoint: WebhookEndpointConfig,
  signature: string,
  event: string,
  deliveryId: string
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(endpoint.headers ?? {})) {
    if (RESERVED_WEBHOOK_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  // Reserved headers last, so nothing registrant-controlled can
  // override the signature.
  headers["Content-Type"] = "application/json";
  headers["X-Honocube-Signature"] = signature;
  headers["X-Honocube-Event"] = event;
  headers["X-Honocube-Delivery"] = deliveryId;
  return headers;
}

/**
 * Dispatches a single webhook notification with HMAC-SHA256 headers,
 * through the shared outbound-URL guard. A blocked destination is
 * never fetched; the delivery record carries the block as its error.
 * The stored `responseBody` is a capped prefix, never the full body.
 */
export async function dispatchSingleWebhook(
  endpoint: WebhookEndpointConfig,
  record: OutboxRecord,
  options?: DispatchWebhookOptions
): Promise<WebhookDeliveryRecord> {
  const deliveryId = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).substring(2) + Date.now().toString(36);

  const timestamp = options?.timestamp ?? Math.floor(Date.now() / 1000);
  const startTime = Date.now();
  const signature = await signWebhookPayload(record, endpoint.secret, timestamp);
  const headers = buildWebhookHeaders(endpoint, signature, String(record.event), deliveryId);

  const base = {
    id: deliveryId,
    // Delivery tenant is populated on every dispatch (C4): the record's
    // tenant, falling back to the endpoint's tenant for test pings.
    tenantId: record.tenantId != null ? String(record.tenantId) : endpoint.tenantId ?? null,
    outboxId: record.id,
    endpointUrl: endpoint.url,
    event: String(record.event),
    attempt: (record.attempts ?? 0) + 1,
    requestHeaders: headers,
    requestPayload: record,
    timestamp: new Date().toISOString(),
  };

  const fetchImpl = options?.fetchFn ?? globalThis.fetch;
  if (!fetchImpl) {
    return {
      ...base,
      statusCode: null,
      durationMs: 0,
      error: "No fetch implementation available",
      responseBody: null,
    };
  }

  try {
    const { response, bodyText } = await guardedFetch(
      endpoint.url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(toJsonSafe(record)),
      },
      { ...(options?.outbound ?? {}), fetchFn: fetchImpl }
    );

    const isOk = response.ok;
    return {
      ...base,
      statusCode: response.status,
      durationMs: Date.now() - startTime,
      // Status line only — the body is not echoed into the error.
      error: isOk ? null : `HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ""}`,
      responseBody: bodyText,
    };
  } catch (err: any) {
    return {
      ...base,
      statusCode: null,
      durationMs: Date.now() - startTime,
      error: err instanceof OutboundUrlError
        ? `Blocked outbound webhook URL (${err.reason}): ${err.message}`
        : err?.message ?? String(err),
      responseBody: null,
    };
  }
}

export interface ProcessOutboxOptions {
  outboxTable: any;
  endpoints?: WebhookEndpointConfig[];
  maxAttempts?: number;
  retryBackoffMs?: number;
  limit?: number;
  fetch?: typeof fetch;
  now?: number;
  /** Operator-owned SSRF egress policy, applied to every dispatch. */
  outbound?: OutboundUrlOptions;
}

export interface ProcessOutboxResult {
  processed: number;
  delivered: number;
  failed: number;
  skipped: number;
}

/**
 * Pulls pending and due-for-retry records from an outbox table and dispatches them to configured subscribers.
 * Updates delivery statuses, attempt counts, and nextRetryAt backoffs.
 */
export async function processOutboxQueue(
  adapter: any,
  options: ProcessOutboxOptions
): Promise<ProcessOutboxResult> {
  const limit = options.limit ?? 50;
  const nowMs = options.now ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const endpoints = options.endpoints ?? [];
  const maxAttempts = options.maxAttempts ?? 3;
  const retryBackoffMs = options.retryBackoffMs ?? 1000;
  const fetchFn = options.fetch ?? globalThis.fetch;

  const result: ProcessOutboxResult = {
    processed: 0,
    delivered: 0,
    failed: 0,
    skipped: 0,
  };

  if (!endpoints || endpoints.length === 0) {
    return result;
  }

  const columnNames = adapter.getColumnNames(options.outboxTable);
  const colRecordId = columnNames.includes("record_id") ? "record_id" : "recordId";
  const colNextRetry = columnNames.includes("next_retry_at") ? "next_retry_at" : "nextRetryAt";
  const colCreatedAt = columnNames.includes("created_at") ? "created_at" : "createdAt";
  const colTenantId = columnNames.includes("tenant_id") ? "tenant_id" : "tenantId";

  const rawRows: any[] = await adapter.findMany(options.outboxTable, {
    where: (cols: any, { and, or, eq, lt, lte }: any) => {
      const isPending = eq(cols.status, "pending");
      const nextRetryCol = cols[colNextRetry];
      // A `failed` row is poll-due only when a retry was explicitly
      // scheduled (nextRetryAt set and due). Terminal failures —
      // max attempts, non-retryable, jobs-mode dead letters — carry
      // nextRetryAt: null and must never be resurrected by the poll;
      // `processing` rows (jobs-owned) are likewise never selected.
      const isDueRetry = and(
        eq(cols.status, "failed"),
        lt(cols.attempts, maxAttempts),
        lte(nextRetryCol, nowIso)
      );
      return or(isPending, isDueRetry);
    },
    limit,
  });

  if (!rawRows || rawRows.length === 0) {
    return result;
  }

  for (const raw of rawRows) {
    result.processed++;
    let payload = raw.payload;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        // Keep as string
      }
    }

    const record: OutboxRecord = {
      id: raw.id,
      resource: raw.resource,
      recordId: raw[colRecordId],
      event: raw.event,
      payload,
      tenantId: raw[colTenantId] ?? null,
      status: raw.status,
      attempts: Number(raw.attempts ?? 0),
      lastError: raw.lastError ?? raw.last_error ?? null,
      nextRetryAt: raw[colNextRetry] ?? null,
      createdAt: raw[colCreatedAt],
      updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
    };

    const matching = endpoints.filter(
      (ep) =>
        !ep.disabled &&
        // Tenant equality (C4/H7): no global endpoints.
        tenantIdsEqual(ep.tenantId, record.tenantId) &&
        isWebhookEventMatch(ep.events, record.resource, record.event)
    );

    if (matching.length === 0) {
      result.skipped++;
      continue;
    }

    let allSuccess = true;
    let lastError: string | null = null;
    const currentAttempt = record.attempts + 1;

    for (const ep of matching) {
      if (ep.filter) {
        const allowed = await ep.filter(record);
        if (!allowed) continue;
      }

      const delivery = await dispatchSingleWebhook(ep, record, { fetchFn, outbound: options.outbound });

      if (delivery.error || (delivery.statusCode && (delivery.statusCode < 200 || delivery.statusCode >= 300))) {
        allSuccess = false;
        lastError = delivery.error ?? `HTTP ${delivery.statusCode}`;
      }
    }

    const newStatus: OutboxStatus = allSuccess
      ? "delivered"
      : currentAttempt >= maxAttempts
      ? "failed"
      : "pending";

    const nextRetryAt =
      !allSuccess && currentAttempt < maxAttempts
        ? new Date(nowMs + calculateRetryBackoff(currentAttempt, retryBackoffMs)).toISOString()
        : null;

    if (allSuccess) {
      result.delivered++;
    } else {
      result.failed++;
    }

    const updatePayload: Record<string, any> = {
      status: newStatus,
      attempts: currentAttempt,
      lastError,
      nextRetryAt,
      updatedAt: new Date().toISOString(),
    };

    const mappedUpdate: Record<string, any> = {};
    if (columnNames.includes("status")) mappedUpdate.status = newStatus;
    if (columnNames.includes("attempts")) mappedUpdate.attempts = currentAttempt;
    if (columnNames.includes("last_error")) mappedUpdate.last_error = lastError;
    else if (columnNames.includes("lastError")) mappedUpdate.lastError = lastError;
    if (columnNames.includes("next_retry_at")) mappedUpdate.next_retry_at = nextRetryAt;
    else if (columnNames.includes("nextRetryAt")) mappedUpdate.nextRetryAt = nextRetryAt;
    if (columnNames.includes("updated_at")) mappedUpdate.updated_at = updatePayload.updatedAt;
    else if (columnNames.includes("updatedAt")) mappedUpdate.updatedAt = updatePayload.updatedAt;

    await adapter.update(options.outboxTable, record.id, mappedUpdate);
  }

  return result;
}
