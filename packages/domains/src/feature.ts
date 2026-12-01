/**
 * createDomainsFeature — multi-tenant domain routing (RFC 0003 Phase 3.9).
 *
 * Mounts `/domains*` admin routes over the domain manager. Ownership
 * verification is honest: without a `verifyDns` provider the manager
 * refuses (1.8) — pass one (DnsProviderPort) for real checks.
 */

import type { Feature, FeatureContext, DomainManagerOptions, DomainManager } from "@honocube/contracts";
import { createDomainManager } from "./manager.js";

export interface DomainsFeatureOptions extends DomainManagerOptions {
  /** Reuse an existing manager (e.g. the one wired into tenancy). */
  manager?: DomainManager;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createDomainsFeature(options: DomainsFeatureOptions = {}): Feature {
  const { manager: provided, authorize, ...config } = options;
  const manager = provided ?? createDomainManager(config);

  return {
    name: "domains",

    register(ctx: FeatureContext) {
      const api = ctx.app;
      (api as any).domainManager = manager;

      const guard = async (c: any): Promise<Response | null> => {
        if (!authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage custom domains." }, 403);
      };

      api.get("/domains", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const tenantId = c.get?.("tenantId") || c.req.query("tenantId");
        const list = manager.listDomains(tenantId);
        return c.json({ data: list, total: list.length });
      });

      api.post("/domains", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        if (!body.domain || body.tenantId === undefined) {
          return c.json({ error: "domain and tenantId are required" }, 400);
        }
        try {
          const mapping = manager.registerDomain(body);
          return c.json({ data: mapping }, 201);
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to register domain." }, 400);
        }
      });

      api.post("/domains/:id/verify", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        try {
          const result = await manager.verifyDomain(c.req.param("id"));
          return c.json({ verified: result.verified, data: result.mapping, error: result.error });
        } catch (err: any) {
          return c.json({ error: err?.message || "Verification failed." }, 400);
        }
      });

      api.post("/domains/:id/primary", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        const tenantId = body.tenantId ?? c.get?.("tenantId");
        const updated = manager.setPrimaryDomain(tenantId, c.req.param("id"));
        if (!updated) return c.json({ error: "Domain not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/domains/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: manager.removeDomain(c.req.param("id")) });
      });

      api.get("/domains/resolve", async (c: any) => {
        const host = c.req.query("host") || c.req.header("host") || "";
        const resolution = await manager.resolveTenantFromHost(host);
        return c.json({ data: resolution });
      });
    },
  };
}
