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
  Jobs,
  OutboundUrlOptions,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  requireTenant,
  scopeForEventTenant,
  tenantScopeMatches,
  isPluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import {
  generateWebhookSecret,
  assertOutboundUrl,
  validateOutboundUrl,
  OutboundUrlError,
} from "@honocube/contracts";
import { dispatchSingleWebhook } from "./pipeline.js";
import { deliverWebhookRecord, enqueueWebhookDelivery } from "./jobs.js";
import type { OutboxStore, DeliveryStore, WebhookEndpointStore } from "./store.js";

export interface WebhookPluginOptions {
  /** Static endpoints seeded into the registry at boot. */
  endpoints?: WebhookEndpoint[];
  /**
   * Persistence ports — all three are required; there is no implicit
   * in-memory default (table-ports pattern, audit precedent). Pass
   * the Drizzle stores from `@honocube/webhooks/drizzle` for durable
   * delivery, or the `createMemory*` stores as an explicit dev/test
   * choice.
   */
  endpointStore: WebhookEndpointStore;
  outboxStore: OutboxStore;
  deliveryStore: DeliveryStore;
  /** Guards every /webhooks route; third arg carries read/write/clear/send. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /**
   * Tenant isolation (C4). Default multi: routes 403 when no tenant
   * resolves, endpoints/deliveries are tenant-scoped, static endpoints
   * must carry `tenantId` (no global endpoints). Explicit single-tenant
   * opt-out: `{ mode: "single" }`.
   */
  tenancy?: PluginTenancyOptions;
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
  /**
   * Opt-in background delivery: when a jobs client is configured,
   * `afterCommit` enqueues one `webhooks.deliver` job per outbox
   * record instead of delivering inline, and the queue owns
   * retry/backoff/dead-lettering (`maxAttempts`/`retryBackoffMs` map
   * onto the job retry policy exactly). Register
   * `createWebhookDeliveryJob(...)` — sharing these stores/config —
   * in the jobs registry/runner, and match tenancy on both sides.
   * When absent, behaviour is unchanged: inline delivery per `mode`
   * plus the outbox poll for retries. The `/webhooks/test` ping stays
   * inline either way. See `./jobs.js`.
   */
  jobs?: Jobs;
  /**
   * "async" schedules delivery after the current task; "sync" awaits
   * it. With `jobs` configured this governs awaiting the *enqueue*,
   * not the delivery.
   */
  mode?: "async" | "sync";
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

/** Endpoint secrets are write-only: never returned in list/detail/create. */
const redactEndpoint = (endpoint: any) => {
  if (!endpoint || typeof endpoint !== "object") return endpoint;
  const { secret: _secret, ...rest } = endpoint;
  return { ...rest, hasSecret: Boolean(_secret) };
};

export function createWebhookPlugin(options: WebhookPluginOptions): Plugin {
  // Explicit store choice: silently defaulting the outbox/registry to
  // process memory loses deliveries on restart and splits state
  // across instances. Fail at construction, naming the missing port.
  for (const key of ["endpointStore", "outboxStore", "deliveryStore"] as const) {
    if (!options?.[key]) {
      throw new Error(
        `createWebhookPlugin: ${key} is required — there is no implicit ` +
          `in-memory default. Pass the Drizzle store from ` +
          `"@honocube/webhooks/drizzle", your own port implementation, or ` +
          `a createMemory* store as an explicit dev/test choice.`
      );
    }
  }
  // Static endpoints are operator configuration: fail fast at boot on
  // a destination the egress policy would block at delivery time.
  for (const ep of options.endpoints ?? []) validateOutboundUrl(ep.url, options.outbound);
  const endpointStore = options.endpointStore;
  const staticEndpoints = (options.endpoints ?? []).map((ep) => {
    if (options.tenancy?.mode === "single") {
      return { ...ep, tenantId: ep.tenantId ?? scopeForEventTenant(undefined, options.tenancy)!.tenantId };
    }
    if (!ep.tenantId) {
      // No global endpoints (C4): a static endpoint without a tenant
      // would receive every tenant's events. Fail at boot, loudly.
      throw new Error(
        `Static webhook endpoint "${ep.id}" has no tenantId. ` +
          'Set tenantId per endpoint, or opt into single-tenant mode with tenancy: { mode: "single" }.'
      );
    }
    return ep;
  });
  const endpointRegistration = Promise.all(
    staticEndpoints.map((ep) => endpointStore.register(ep))
  );
  const outboxStore = options.outboxStore;
  const deliveryStore = options.deliveryStore;
  // Fail-fast defaults (P0.6): an explicitly passed memory store is
  // allowed with a warning under workers/node-multi; it is never
  // chosen implicitly.
  const assertStores = (runtime?: RuntimeKind, state?: RuntimeStateConfig) => {
    assertStoreChoice({ concern: "webhooks.endpoint-store", store: endpointStore, runtime, state });
    assertStoreChoice({ concern: "webhooks.outbox-store", store: outboxStore, runtime, state });
    assertStoreChoice({ concern: "webhooks.delivery-store", store: deliveryStore, runtime, state });
  };
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStores(options.runtime, options.state);
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxAttempts = options.maxAttempts ?? 3;
  const retryBackoffMs = options.retryBackoffMs ?? 1000;
  if (options.jobs !== undefined && typeof options.jobs?.enqueue !== "function") {
    throw new Error(
      `createWebhookPlugin: jobs must be a jobs client with enqueue() ` +
        `(the contracts Jobs interface, e.g. createJobs from "@honocube/jobs"). ` +
        `Omit it for inline delivery + outbox poll.`
    );
  }
  if (options.jobs !== undefined && typeof outboxStore.claimPending !== "function") {
    // Jobs mode atomically claims the record (pending -> processing
    // only) before enqueueing so the outbox poll can never race the
    // queue, and a record the poll already delivered/failed is never
    // resurrected. An unconditional updateStatus cannot offer that
    // single delivery path — fail at construction, not as double
    // delivery. (Custom stores: implement claimPending as one
    // conditional UPDATE ... WHERE status = 'pending'.)
    throw new Error(
      `createWebhookPlugin: jobs mode requires an outboxStore with claimPending() ` +
        `(the shipped memory/Drizzle stores have one) so records can be claimed ` +
        `atomically for the queue before enqueueing.`
    );
  }

  // Inline delivery — the pre-jobs path, unchanged. The shared core
  // lives in ./jobs.js so the job handler cannot drift from it.
  const deliver = async (record: OutboxRecord): Promise<void> => {
    await endpointRegistration;
    await deliverWebhookRecord(record, {
      endpointStore,
      deliveryStore,
      outboxStore,
      fetchFn,
      outbound: options.outbound,
      tenancy: options.tenancy,
      maxAttempts,
      retryBackoffMs,
      attempt: (record.attempts ?? 0) + 1,
    });
  };

  // Jobs path: the queue is the single delivery path. Atomically
  // claim the record (pending -> processing only) BEFORE
  // enqueueing so the outbox poll (listDue / processOutboxQueue)
  // can never pick a jobs-owned record and race the queue retry —
  // and if the poll already won the race between commit and claim
  // (delivered, failed, or claimed), the claim loses and enqueueing
  // is skipped instead of resurrecting the record or rewinding its
  // attempts from this stale snapshot. An enqueue failure is ambiguous
  // — the job may have landed — so there is deliberately no inline
  // fallback (that was a double-delivery path): the record stays
  // `processing` and recoverStuckWebhookDeliveries re-enqueues it
  // past its lease under the same idempotency key.
  const enqueueDelivery = async (record: OutboxRecord): Promise<void> => {
    await endpointRegistration;
    // Unstamped record in multi mode delivers to nobody (C4), exactly
    // as inline; do not claim it into a stuck processing state.
    if (!scopeForEventTenant(record.tenantId, options.tenancy)) return;
    let claimed: boolean;
    try {
      claimed = await outboxStore.claimPending!(record.id);
    } catch (err) {
      // Claim errored: do not enqueue — the poll remains the single
      // delivery path for a still-pending record, and enqueueing
      // anyway would race it.
      console.error(
        `[@honocube/webhooks] could not claim outbox record ${record.id} for the queue; ` +
          `not enqueueing, leaving it to the outbox poll:`,
        err
      );
      return;
    }
    if (!claimed) return; // Poll/terminal state won; skip enqueue.
    try {
      await enqueueWebhookDelivery(options.jobs!, record, {
        tenancy: options.tenancy,
        maxAttempts,
        retryBackoffMs,
      });
    } catch (err) {
      console.error(
        `[@honocube/webhooks] enqueue failed for outbox record ${record.id}; ` +
          `NOT delivering inline (the enqueue may have landed). The record stays ` +
          `processing — recoverStuckWebhookDeliveries re-enqueues it past its lease:`,
        err
      );
    }
  };

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage webhooks." };

  return {
    name: "webhooks",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/webhooks" }], outboxSink: true },
    permissions: ["webhooks:manage"],
    authorization,

    // Enlists in the write batch (Drizzle store) or defers itself
    // (memory store) via the kernel enlistment context (H23).
    outboxSinkEnlists: true,

    async outboxSink(entry: OutboxRecord, tx: any, _c: any, _appContext: any, enlistment?: any) {
      if (enlistment?.batch && outboxStore.enlistStatement) {
        // Same atomic batch as the mutation: commits/rolls back with it.
        enlistment.enlist(outboxStore.enlistStatement(entry, tx));
        return;
      }
      if (!outboxStore.inTransaction && enlistment?.defer) {
        // Memory/custom store cannot join the transaction/batch:
        // persist only after this request's write commits, so a failed
        // write leaves no orphan outbox row. Delivery (afterCommit)
        // is queued after this, preserving order.
        enlistment.defer(async () => { await outboxStore.record(entry); });
        return;
      }
      // Persist only within the caller's transaction. Delivery begins after
      // its actual commit, not as a racing task during an open libSQL client.
      await (outboxStore.inTransaction?.(tx) ?? outboxStore).record(entry);
    },

    async afterCommit(entry: OutboxRecord, c: any) {
      const run = (options.jobs ? enqueueDelivery(entry) : deliver(entry)).catch((err) => {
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
      assertStores(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "webhooks");


      // Every route: requireTenant first (403 unresolved, never
      // all/global), then scoped store ops; another tenant's object
      // reads as 404 and cross-tenant id reuse is 409 (C4).

      // GET /webhooks
      api.get("/webhooks", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const endpoints = (await endpointStore.list(tenant.scope)).filter((ep) =>
          tenantScopeMatches(tenant.scope, ep.tenantId)
        );
        return c.json({ data: endpoints.map(redactEndpoint) });
      });

      // POST /webhooks
      api.post("/webhooks", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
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
        const { tenantId: _bodyTenant, ...rest } = body;
        if (rest.id) {
          const own = await endpointStore.get(rest.id, tenant.scope);
          if (own && tenantScopeMatches(tenant.scope, own.tenantId)) {
            return c.json({ error: "Webhook endpoint id already exists", code: "TENANT_ID_CONFLICT" }, 409);
          }
        }
        try {
          const endpoint = await endpointStore.register(
            {
              ...rest,
              id: rest.id || undefined,
              events: rest.events?.length ? rest.events : ["*"],
              enabled: rest.enabled !== false,
              tenantId: tenant.tenantId,
            },
            tenant.scope
          );
          return c.json({ data: redactEndpoint(endpoint) }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      // GET /webhooks/deliveries
      api.get("/webhooks/deliveries", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const deliveries = (await deliveryStore.list({
          endpointUrl: c.req.query("endpointUrl"),
          event: c.req.query("event"),
          status: c.req.query("status") as any,
          limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
          tenant: tenant.scope,
        })).filter((d) => tenantScopeMatches(tenant.scope, d.tenantId));
        return c.json({ data: deliveries });
      });

      // POST /webhooks/deliveries/clear — caller's tenant only.
      api.post("/webhooks/deliveries/clear", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        await deliveryStore.clear(tenant.scope);
        return c.json({ success: true });
      });

      // GET /webhooks/deliveries/:id
      api.get("/webhooks/deliveries/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const delivery = await deliveryStore.get(c.req.param("id"), tenant.scope);
        if (!delivery || !tenantScopeMatches(tenant.scope, delivery.tenantId)) {
          return c.json({ error: "Webhook delivery not found" }, 404);
        }
        return c.json({ data: delivery });
      });

      // POST /webhooks/test — sends a ping; delivery stamped with caller tenant.
      api.post("/webhooks/test", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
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
          tenantId: tenant.tenantId,
          status: "pending",
          attempts: 0,
          createdAt: new Date().toISOString(),
        };
        const delivery = await dispatchSingleWebhook(
          { url: body.url, secret: body.secret, headers: body.headers, disabled: false, tenantId: tenant.tenantId },
          record,
          { fetchFn, outbound: options.outbound }
        );
        await deliveryStore.record({ ...delivery, tenantId: tenant.tenantId });
        return c.json({ data: { ...delivery, tenantId: tenant.tenantId } });
      });

      // GET /webhooks/:id
      api.get("/webhooks/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const endpoint = await endpointStore.get(c.req.param("id"), tenant.scope);
        if (!endpoint || !tenantScopeMatches(tenant.scope, endpoint.tenantId)) {
          return c.json({ error: "Webhook endpoint not found" }, 404);
        }
        return c.json({ data: redactEndpoint(endpoint) });
      });

      // PUT/PATCH /webhooks/:id — update an endpoint in place.
      // Partial: omitted fields keep their stored values (secret is
      // write-only, so omitting it keeps the current secret; sending
      // one rotates it). A new url is re-validated against the
      // egress policy; id/tenantId are immutable. Another tenant's
      // endpoint reads as 404, exactly like GET/DELETE.
      const updateEndpoint = async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await endpointStore.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Webhook endpoint not found" }, 404);
        }
        const body = await c.req.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return c.json({ error: "JSON object body is required" }, 400);
        }
        const { tenantId: _bodyTenant, id: _bodyId, ...rest } = body;
        if (rest.url !== undefined) {
          if (!rest.url) return c.json({ error: "url must not be empty" }, 400);
          try {
            await assertOutboundUrl(rest.url, options.outbound);
          } catch (error: any) {
            if (error instanceof OutboundUrlError) {
              return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
            }
            throw error;
          }
        }
        if (rest.secret !== undefined && !rest.secret) {
          return c.json({ error: "secret must not be empty; omit it to keep the current secret" }, 400);
        }
        const updates: Partial<WebhookEndpoint> = {};
        for (const key of ["url", "secret", "events", "enabled", "headers", "name", "description"] as const) {
          if (rest[key] !== undefined) (updates as any)[key] = rest[key];
        }
        if (updates.events !== undefined && !updates.events?.length) {
          updates.events = ["*"];
        }
        try {
          const updated = await endpointStore.update(
            c.req.param("id"),
            updates,
            tenant.scope
          );
          if (!updated) return c.json({ error: "Webhook endpoint not found" }, 404);
          return c.json({ data: redactEndpoint(updated) });
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      };
      api.put("/webhooks/:id", updateEndpoint);
      api.patch("/webhooks/:id", updateEndpoint);

      // DELETE /webhooks/:id
      api.delete("/webhooks/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const endpoint = await endpointStore.get(c.req.param("id"), tenant.scope);
        if (!endpoint || !tenantScopeMatches(tenant.scope, endpoint.tenantId)) {
          return c.json({ error: "Webhook endpoint not found" }, 404);
        }
        const removed = await endpointStore.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Webhook endpoint not found" }, 404);
        return c.json({ success: removed });
      });
    },
  };
}

export { generateWebhookSecret };
