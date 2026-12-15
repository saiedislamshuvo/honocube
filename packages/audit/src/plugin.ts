/**
 * createAuditPlugin — the opt-in activity-log plugin (RFC 0003 Phase 3.1).
 *
 * Mounts the `/audit-logs*` admin routes and receives mutation audit entries
 * from the kernel's seam (`Plugin.auditSink`). Registration is explicit —
 * nothing is wired unless the plugin is passed to `createApp({ plugins })`.
 */

import type { AuditEntry, Plugin, PluginContext } from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";

export interface AuditPluginOptions {
  /** Persistence port — memory, Drizzle, or a custom implementation. */
  store: AuditLogStore;
  /**
   * Guards every /audit-logs route. When configured, the hook runs on reads
   * and writes and the route answers 403 on false.
   */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createAuditPlugin(options: AuditPluginOptions): Plugin {
  const { store, authorize, public: publicAccess } = options;

  const authorization = { authorize, public: publicAccess, message: "Unauthorized to manage audit logs." };

  return {
    name: "audit",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/audit-logs" }], auditSink: true },
    permissions: ["audit:manage"],
    authorization,

    async auditSink(entry: AuditEntry) {
      await store.record(entry);
    },

    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "audit");


      // GET /audit-logs
      api.get("/audit-logs", async (c: any) => {
        const entries = await store.getEntries({
          resource: c.req.query("resource"),
          recordId: c.req.query("recordId"),
          action: c.req.query("action"),
          actorId: c.req.query("actorId"),
          tenantId: resolvedTenantId(c),
          limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
        });
        return c.json({ data: entries, total: entries.length });
      });

      // GET /audit-logs/resource/:resource/:recordId
      api.get("/audit-logs/resource/:resource/:recordId", async (c: any) => {
        const trail = await store.getRecordTrail(c.req.param("resource"), c.req.param("recordId"));
        return c.json({ data: trail, total: trail.length });
      });

      // GET /audit-logs/:id
      api.get("/audit-logs/:id", async (c: any) => {
        const entry = await store.getEntry(c.req.param("id"));
        if (!entry) return c.json({ error: "Audit entry not found" }, 404);
        return c.json({ data: entry });
      });

      // POST /audit-logs (manual entry)
      api.post("/audit-logs", async (c: any) => {
        const body = await c.req.json().catch(() => ({}));
        if (!body.resource || !body.recordId || !body.action) {
          return c.json({ error: "resource, recordId and action are required" }, 400);
        }
        const entry = await store.record({
          ...body,
          tenantId: resolvedTenantId(c),
          timestamp: body.timestamp || new Date().toISOString(),
        });
        return c.json({ data: entry }, 201);
      });

      // POST /audit-logs/clear
      api.post("/audit-logs/clear", async (c: any) => {
        await store.clear();
        return c.json({ success: true });
      });
    },
  };
}
