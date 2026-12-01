/**
 * createAuditFeature — the opt-in activity-log feature (RFC 0003 Phase 3.1).
 *
 * Mounts the `/audit-logs*` admin routes and receives mutation audit entries
 * from the kernel's seam (`Feature.auditSink`). Registration is explicit —
 * nothing is wired unless the feature is passed to `createApp({ features })`.
 */

import type { AuditEntry, Feature, FeatureContext } from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";

export interface AuditFeatureOptions {
  /** Persistence port — memory, Drizzle, or a custom implementation. */
  store: AuditLogStore;
  /**
   * Guards every /audit-logs route. When configured, the hook runs on reads
   * and writes and the route answers 403 on false.
   */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createAuditFeature(options: AuditFeatureOptions): Feature {
  const { store, authorize } = options;

  return {
    name: "audit",

    async auditSink(entry: AuditEntry) {
      await store.record(entry);
    },

    register(ctx: FeatureContext) {
      const api = ctx.app;

      const guard = async (c: any): Promise<Response | null> => {
        if (!authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await authorize(c, appContext);
        return ok
          ? null
          : c.json({ error: "Unauthorized to manage audit logs." }, 403);
      };

      // GET /audit-logs
      api.get("/audit-logs", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const entries = await store.getEntries({
          resource: c.req.query("resource"),
          recordId: c.req.query("recordId"),
          action: c.req.query("action"),
          actorId: c.req.query("actorId"),
          tenantId: c.req.query("tenantId") || c.get?.("tenantId"),
          limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
        });
        return c.json({ data: entries, total: entries.length });
      });

      // GET /audit-logs/resource/:resource/:recordId
      api.get("/audit-logs/resource/:resource/:recordId", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const trail = await store.getRecordTrail(c.req.param("resource"), c.req.param("recordId"));
        return c.json({ data: trail, total: trail.length });
      });

      // GET /audit-logs/:id
      api.get("/audit-logs/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const entry = await store.getEntry(c.req.param("id"));
        if (!entry) return c.json({ error: "Audit entry not found" }, 404);
        return c.json({ data: entry });
      });

      // POST /audit-logs (manual entry)
      api.post("/audit-logs", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        if (!body.resource || !body.recordId || !body.action) {
          return c.json({ error: "resource, recordId and action are required" }, 400);
        }
        const entry = await store.record({
          ...body,
          timestamp: body.timestamp || new Date().toISOString(),
        });
        return c.json({ data: entry }, 201);
      });

      // POST /audit-logs/clear
      api.post("/audit-logs/clear", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        await store.clear();
        return c.json({ success: true });
      });
    },
  };
}
