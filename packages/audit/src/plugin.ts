/**
 * createAuditPlugin — the opt-in activity-log plugin (RFC 0003 Phase 3.1).
 *
 * Mounts the `/audit-logs*` admin routes and receives mutation audit entries
 * from the kernel's seam (`Plugin.auditSink`). Registration is explicit —
 * nothing is wired unless the plugin is passed to `createApp({ plugins })`.
 *
 * Tenant isolation (C4): every route resolves the caller's tenant first
 * (403 when unresolved, never all-tenants), reads/trail/clear are scoped
 * to that tenant, and the manual-entry route forces actor + tenant from
 * request context with `source: "manual"` — a caller cannot forge
 * another actor's or tenant's entry, its id, or its timestamp.
 */

import type {
  AuditEntry,
  Plugin,
  PluginContext,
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
  assertStoreChoice,
} from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";
import { auditEntriesToCsv } from "./retention.js";

export interface AuditPluginOptions {
  /** Persistence port — memory, Drizzle, or a custom implementation. */
  store: AuditLogStore;
  /**
   * Guards every /audit-logs route. When configured, the hook runs on reads
   * and writes and the route answers 403 on false. The third argument
   * carries the action (`read` | `write` | `clear` | `send`) so clearing
   * can require more than reading.
   */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /**
   * Tenant isolation (C4). Default multi: routes 403 when no tenant
   * resolves and entries are tenant-scoped. Explicit single-tenant
   * opt-out: `{ mode: "single" }` (one bucket, legacy unstamped rows).
   */
  tenancy?: PluginTenancyOptions;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

/** Actor identity from resolved context only — never from the body. */
const resolvedActorId = (c: any): string | number | null => {
  const appContext = c.get?.("appContext") || {};
  const value =
    appContext.actorId ??
    appContext.userId ??
    appContext.user?.id ??
    appContext.actor?.id ??
    appContext.id ??
    appContext.sub;
  return typeof value === "string" || typeof value === "number" ? value : null;
};

export function createAuditPlugin(options: AuditPluginOptions): Plugin {
  const { store, authorize, public: publicAccess } = options;
  // Audit already requires an explicit store (the P0.6 precedent), so
  // there is no implicit default to refuse; an explicitly passed
  // memory store is allowed with a warning under multi-instance
  // runtimes, like every other concern.
  const assertStore = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({ concern: "audit.store", store, runtime, state });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  const authorization = { authorize, public: publicAccess, message: "Unauthorized to manage audit logs." };

  return {
    name: "audit",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/audit-logs" }], auditSink: true },
    permissions: ["audit:manage"],
    authorization,

    async auditSink(entry: AuditEntry) {
      const scope = scopeForEventTenant(entry.tenantId, options.tenancy);
      await store.record({
        ...entry,
        source: entry.source ?? "kernel",
        // In single mode an unstamped kernel entry belongs to the bucket.
        ...(scope && entry.tenantId == null ? { tenantId: scope.tenantId } : {}),
      });
    },

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "audit");

      // GET /audit-logs
      api.get("/audit-logs", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const entries = (await store.getEntries(tenant.scope, {
          resource: c.req.query("resource"),
          recordId: c.req.query("recordId"),
          action: c.req.query("action"),
          actorId: c.req.query("actorId"),
          limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
        })).filter((e) => tenantScopeMatches(tenant.scope, e.tenantId));
        return c.json({ data: entries, total: entries.length });
      });

      // GET /audit-logs/export?format=csv|json — tenant-scoped like
      // every read; diffs preserved. Registered before /:id.
      api.get("/audit-logs/export", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const format = c.req.query("format") ?? "json";
        if (format !== "csv" && format !== "json") {
          return c.json({ error: "format must be csv or json" }, 400);
        }
        const limit = Math.min(
          Math.max(Number(c.req.query("limit")) || 1000, 1),
          10_000
        );
        const entries = (await store.getEntries(tenant.scope, {
          resource: c.req.query("resource"),
          recordId: c.req.query("recordId"),
          action: c.req.query("action"),
          actorId: c.req.query("actorId"),
          startDate: c.req.query("startDate"),
          endDate: c.req.query("endDate"),
          limit,
        })).filter((e) => tenantScopeMatches(tenant.scope, e.tenantId));
        if (format === "csv") {
          return c.text(auditEntriesToCsv(entries), 200, {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="audit-logs.csv"',
          });
        }
        return c.json({ data: entries, total: entries.length });
      });

      // GET /audit-logs/resource/:resource/:recordId
      api.get("/audit-logs/resource/:resource/:recordId", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const trail = (await store.getRecordTrail(
          c.req.param("resource"),
          c.req.param("recordId"),
          tenant.scope
        )).filter((e) => tenantScopeMatches(tenant.scope, e.tenantId));
        return c.json({ data: trail, total: trail.length });
      });

      // GET /audit-logs/:id
      api.get("/audit-logs/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const entry = await store.getEntry(c.req.param("id"), tenant.scope);
        if (!entry || !tenantScopeMatches(tenant.scope, entry.tenantId)) {
          return c.json({ error: "Audit entry not found" }, 404);
        }
        return c.json({ data: entry });
      });

      // POST /audit-logs (manual entry) — actor/tenant/id/timestamp are
      // server-forced and the entry is marked source:"manual" (C4), so
      // it can never masquerade as a kernel entry or another tenant's.
      api.post("/audit-logs", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json().catch(() => ({}));
        if (!body.resource || !body.recordId || !body.action) {
          return c.json({ error: "resource, recordId and action are required" }, 400);
        }
        const entry = await store.record({
          resource: String(body.resource),
          recordId: body.recordId,
          action: body.action,
          metadata:
            body.metadata && typeof body.metadata === "object" ? body.metadata : undefined,
          actorId: resolvedActorId(c),
          impersonatorId: null,
          tenantId: tenant.tenantId,
          source: "manual",
          timestamp: new Date().toISOString(),
        });
        return c.json({ data: entry }, 201);
      });

      // POST /audit-logs/clear — caller's tenant only.
      api.post("/audit-logs/clear", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        await store.clear(tenant.scope);
        return c.json({ success: true });
      });
    },
  };
}
