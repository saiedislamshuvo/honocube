/**
 * createWebhookPlugin — the opt-in webhook system (RFC 0003 Phase 3.2).
 *
 * Mounts `/webhooks*` admin routes and consumes the kernel's outbox seam
 * (`Plugin.outboxSink`) to deliver events to registered endpoints.
 * Built on the kernel's outbox.sink seam (RFC 0002 §3.4).
 */

import type {
  Plugin,
  PluginContext,
  OutboxRecord,
  WebhookEndpoint,
  WebhookDeliveryRecord,
  OutboundUrlOptions,
} from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import {
  isWebhookEventMatch,
  generateWebhookSecret,
  assertOutboundUrl,
  validateOutboundUrl,
  OutboundUrlError,
} from "@honocube/contracts";
import { dispatchSingleWebhook, toWebhookEndpointConfig, calculateRetryBackoff } from "./pipeline.js";
import type { OutboxStore, DeliveryStore, WebhookEndpointStore } from "./store.js";
import { createMemoryOutboxStore, createMemoryDeliveryStore, createMemoryWebhookEndpointStore } from "./store.js";

export interface WebhookPluginOptions {
  /** Static endpoints seeded into the registry at boot. */
  endpoints?: WebhookEndpoint[];
  endpointStore?: WebhookEndpointStore;
  outboxStore?: OutboxStore;
  deliveryStore?: DeliveryStore;
  /** Guards every /webhooks route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  fetchFn?: typeof fetch;
  /**
   * Operator-owned SSRF egress policy for registration, test and
   * delivery (C3): https-only by default, private/reserved denied,
   * optional allowlist/resolver, timeout, body cap. Registrants
   * cannot widen it.
   */
  outbound?: OutboundUrlOptions;
  maxAttempts?: number;
  retryBackoffMs?: number;
  /** "async" schedules delivery after the current task; "sync" awaits it. */
  mode?: "async" | "sync";
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

/** Endpoint secrets are write-only: never returned in list/detail/create. */
const redactEndpoint = (endpoint: any) => {
  if (!endpoint || typeof endpoint !== "object") return endpoint;
  const { secret: _secret, ...rest } = endpoint;
  return { ...rest, hasSecret: Boolean(_secret) };
};

export function createWebhookPlugin(options: WebhookPluginOptions = {}): Plugin {
  // Static endpoints are operator configuration: fail fast at boot on
  // a destination the egress policy would block at delivery time.
  for (const ep of options.endpoints ?? []) validateOutboundUrl(ep.url, options.outbound);
  const endpointStore = options.endpointStore ?? createMemoryWebhookEndpointStore();
  const endpointRegistration = Promise.all(
    (options.endpoints ?? []).map((ep) => endpointStore.register(ep))
  );
  const outboxStore = options.outboxStore ?? createMemoryOutboxStore();
  const deliveryStore = options.deliveryStore ?? createMemoryDeliveryStore();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxAttempts = options.maxAttempts ?? 3;
  const retryBackoffMs = options.retryBackoffMs ?? 1000;

  const deliver = async (record: OutboxRecord): Promise<void> => {
    await endpointRegistration;
    const all = await endpointStore.list(
      record.tenantId != null ? String(record.tenantId) : undefined
    );
    const matching = all.filter(
      (ep) => ep.enabled !== false && isWebhookEventMatch(ep.events, record.resource, record.event)
    );
    if (matching.length === 0) return;

    let allOk = true;
    let lastError: string | null = null;
    const attempt = (record.attempts ?? 0) + 1;

    for (const ep of matching) {
      const delivery: WebhookDeliveryRecord = await dispatchSingleWebhook(
        toWebhookEndpointConfig(ep),
        record,
        { fetchFn, outbound: options.outbound }
      );
      await deliveryStore.record(delivery);
      if (delivery.error || (delivery.statusCode && (delivery.statusCode < 200 || delivery.statusCode >= 300))) {
        allOk = false;
        lastError = delivery.error ?? `HTTP ${delivery.statusCode}`;
      }
    }

    if (outboxStore.updateStatus) {
      await outboxStore.updateStatus(record.id, {
        status: allOk ? "delivered" : attempt >= maxAttempts ? "failed" : "pending",
        attempts: attempt,
        lastError,
        nextRetryAt:
          !allOk && attempt < maxAttempts
            ? new Date(Date.now() + calculateRetryBackoff(attempt, retryBackoffMs)).toISOString()
            : null,
      });
    }
  };

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage webhooks." };

  return {
    name: "webhooks",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/webhooks" }], outboxSink: true },
    permissions: ["webhooks:manage"],
    authorization,

    async outboxSink(entry: OutboxRecord, tx: any, _c: any) {
      // Persist only within the caller's transaction. Delivery begins after
      // its actual commit, not as a racing task during an open libSQL client.
      await (outboxStore.inTransaction?.(tx) ?? outboxStore).record(entry);
    },

    async afterCommit(entry: OutboxRecord, c: any) {
      const run = deliver(entry).catch((err) => {
        // Delivery failures never fail the mutation; they land in the log.
        console.error("[@honocube/webhooks] delivery error:", err);
      });
      if (options.mode === "sync") {
        await run;
        return;
      }
      let executionCtx: any;
      try {
        executionCtx = c?.executionCtx;
      } catch {
        /* no executionCtx in this runtime */
      }
      if (executionCtx && typeof executionCtx.waitUntil === "function") {
        executionCtx.waitUntil(run);
      } else {
        void run;
      }
    },

    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "webhooks");


      // GET /webhooks
      api.get("/webhooks", async (c: any) => {
        const tenantId = resolvedTenantId(c);
        const endpoints = await endpointStore.list(tenantId);
        return c.json({ data: endpoints.map(redactEndpoint) });
      });

      // POST /webhooks
      api.post("/webhooks", async (c: any) => {
        const body = await c.req.json();
        if (!body.url || !body.secret) {
          return c.json({ error: "url and secret are required" }, 400);
        }
        try {
          await assertOutboundUrl(body.url, options.outbound);
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          throw error;
        }
        const endpoint = await endpointStore.register({
          ...body,
          id: body.id || undefined,
          events: body.events?.length ? body.events : ["*"],
          enabled: body.enabled !== false,
          tenantId: resolvedTenantId(c),
        });
        return c.json({ data: redactEndpoint(endpoint) }, 201);
      });

      // GET /webhooks/deliveries
      api.get("/webhooks/deliveries", async (c: any) => {
        const deliveries = await deliveryStore.list({
          endpointUrl: c.req.query("endpointUrl"),
          event: c.req.query("event"),
          status: c.req.query("status") as any,
          limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
          tenantId: resolvedTenantId(c),
        });
        return c.json({ data: deliveries });
      });

      // POST /webhooks/deliveries/clear
      api.post("/webhooks/deliveries/clear", async (c: any) => {
        await deliveryStore.clear();
        return c.json({ success: true });
      });

      // GET /webhooks/deliveries/:id
      api.get("/webhooks/deliveries/:id", async (c: any) => {
        const delivery = await deliveryStore.get(c.req.param("id"));
        if (!delivery) return c.json({ error: "Webhook delivery not found" }, 404);
        return c.json({ data: delivery });
      });

      // POST /webhooks/test
      api.post("/webhooks/test", async (c: any) => {
        const body = await c.req.json();
        if (!body.url || !body.secret) {
          return c.json({ error: "url and secret are required" }, 400);
        }
        try {
          await assertOutboundUrl(body.url, options.outbound);
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          throw error;
        }
        const record: OutboxRecord = {
          id: `test_${Date.now()}`,
          resource: "system",
          recordId: "test_ping",
          event: body.event || "ping",
          payload: body.payload ?? {
            event: body.event || "ping",
            message: "HonoCube Webhook Test Ping",
            timestamp: new Date().toISOString(),
          },
          status: "pending",
          attempts: 0,
          createdAt: new Date().toISOString(),
        };
        const delivery = await dispatchSingleWebhook(
          { url: body.url, secret: body.secret, headers: body.headers, disabled: false },
          record,
          { fetchFn, outbound: options.outbound }
        );
        await deliveryStore.record(delivery);
        return c.json({ data: delivery });
      });

      // GET /webhooks/:id
      api.get("/webhooks/:id", async (c: any) => {
        const endpoint = await endpointStore.get(c.req.param("id"));
        if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);
        return c.json({ data: redactEndpoint(endpoint) });
      });

      // DELETE /webhooks/:id
      api.delete("/webhooks/:id", async (c: any) => {
        const removed = await endpointStore.delete(c.req.param("id"));
        return c.json({ success: removed });
      });
    },
  };
}

export { generateWebhookSecret };
