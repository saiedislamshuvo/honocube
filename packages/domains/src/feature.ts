import type { Feature, FeatureContext, DomainManager } from "@honocube/contracts";
import { createDomainManager } from "./base-manager.js";
import { createPersistentDomainManager } from "./manager.js";
import type { PersistentDomainManager, PersistentDomainManagerOptions } from "./manager.js";

export type DomainsFeatureOptions = Omit<PersistentDomainManagerOptions, "store"> & {
  store?: PersistentDomainManagerOptions["store"];
  manager?: PersistentDomainManager | DomainManager;
};

export function createDomainsFeature(options: DomainsFeatureOptions = {}): Feature {
  const { manager: provided, authorize, ...config } = options;
  let manager: PersistentDomainManager | DomainManager = provided ?? createDomainManager(config);
  let pending: Promise<PersistentDomainManager | DomainManager> | undefined = provided
    ? Promise.resolve(provided)
    : undefined;

  const ensureManager = () => {
    if (!pending && config.store) pending = createPersistentDomainManager({ ...config, store: config.store });
    return pending;
  };

  return {
    name: "domains",
    register(ctx: FeatureContext) {
      const api = ctx.app;
      const guard = async (c: any): Promise<Response | null> => {
        const resolved = await ensureManager();
        if (resolved) manager = resolved;
        if (!authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage custom domains." }, 403);
      };
      api.get("/domains/resolve", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const host = c.req.query("host") || c.req.header("host") || "";
        return c.json({ data: await manager.resolveTenantFromHost(host) });
      });
      api.get("/domains", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const list = manager.listDomains(c.get?.("tenantId") || c.req.query("tenantId"));
        return c.json({ data: list, total: list.length });
      });
      api.post("/domains", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        if (!body.domain || body.tenantId === undefined) return c.json({ error: "domain and tenantId are required" }, 400);
        try {
          return c.json({ data: await manager.registerDomain(body) }, 201);
        } catch (error: any) {
          return c.json({ error: error?.message || "Failed to register domain." }, 400);
        }
      });
      api.post("/domains/:id/verify", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        try {
          const result = await manager.verifyDomain(c.req.param("id"));
          return c.json({ verified: result.verified, data: result.mapping, error: result.error });
        } catch (error: any) {
          return c.json({ error: error?.message || "Verification failed." }, 400);
        }
      });
      api.post("/domains/:id/primary", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        const updated = await manager.setPrimaryDomain(body.tenantId ?? c.get?.("tenantId"), c.req.param("id"));
        if (!updated) return c.json({ error: "Domain not found" }, 404);
        return c.json({ data: updated });
      });
      api.delete("/domains/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: await manager.removeDomain(c.req.param("id")) });
      });
    },
  };
}
