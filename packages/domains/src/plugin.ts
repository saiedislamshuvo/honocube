import type { Plugin, PluginContext, DomainManager } from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import { createDomainManager } from "./base-manager.js";
import { createPersistentDomainManager } from "./manager.js";
import type { PersistentDomainManager, PersistentDomainManagerOptions } from "./manager.js";

export type DomainsPluginOptions = Omit<PersistentDomainManagerOptions, "store"> & {
  store?: PersistentDomainManagerOptions["store"];
  manager?: PersistentDomainManager | DomainManager;
  /** Guards every /domains route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
};

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createDomainsPlugin(options: DomainsPluginOptions = {}): Plugin {
  const { manager: provided, authorize, public: publicAccess, ...config } = options;
  let manager: PersistentDomainManager | DomainManager = provided ?? createDomainManager(config);
  let pending: Promise<PersistentDomainManager | DomainManager> | undefined = provided
    ? Promise.resolve(provided)
    : undefined;

  const ensureManager = () => {
    if (!pending && config.store) pending = createPersistentDomainManager({ ...config, store: config.store });
    return pending;
  };

  const authorization = { authorize, public: publicAccess, message: "Unauthorized to manage custom domains." };

  return {
    name: "domains",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/domains" }] },
    permissions: ["domains:manage"],
    authorization,
    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "domains");
      api.get("/domains/resolve", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const host = c.req.query("host") || c.req.header("host") || "";
        return c.json({ data: await manager.resolveTenantFromHost(host) });
      });
      api.get("/domains", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const list = manager.listDomains(resolvedTenantId(c));
        return c.json({ data: list, total: list.length });
      });
      api.post("/domains", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const body = await c.req.json().catch(() => ({}));
        const tenantId = resolvedTenantId(c);
        if (!body.domain || tenantId === undefined) return c.json({ error: "domain is required and tenant must be resolved from request context" }, 400);
        try {
          return c.json({ data: await manager.registerDomain({ ...body, tenantId }) }, 201);
        } catch (error: any) {
          return c.json({ error: error?.message || "Failed to register domain." }, 400);
        }
      });
      api.post("/domains/:id/verify", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        try {
          const result = await manager.verifyDomain(c.req.param("id"));
          return c.json({ verified: result.verified, data: result.mapping, error: result.error });
        } catch (error: any) {
          return c.json({ error: error?.message || "Verification failed." }, 400);
        }
      });
      api.post("/domains/:id/primary", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        await c.req.json().catch(() => ({}));
        const tenantId = resolvedTenantId(c);
        if (tenantId === undefined) return c.json({ error: "tenant must be resolved from request context" }, 400);
        const updated = await manager.setPrimaryDomain(tenantId, c.req.param("id"));
        if (!updated) return c.json({ error: "Domain not found" }, 404);
        return c.json({ data: updated });
      });
      api.delete("/domains/:id", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        return c.json({ success: await manager.removeDomain(c.req.param("id")) });
      });
    },
  };
}
