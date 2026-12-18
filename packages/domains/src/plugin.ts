import type { Plugin, PluginContext, DomainManager, DomainMapping } from "@honocube/contracts";
import { guardPluginApp, DomainError } from "@honocube/contracts";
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

/**
 * The verification token is serialized only to the owning tenant at
 * creation (it is the DNS ownership proof). List/verify/primary
 * responses strip it — including the TXT instruction that embeds it.
 */
const serializeMapping = (mapping: DomainMapping, includeToken = false) => {
  if (includeToken) return mapping;
  const { verificationToken: _token, dnsRecords, ...rest } = mapping;
  return {
    ...rest,
    dnsRecords: (dnsRecords ?? []).map((record) =>
      record.type === "TXT" ? { ...record, value: "[redacted]" } : record
    ),
  };
};

const errorResponse = (c: any, error: any, fallback: string) => {
  if (error instanceof DomainError) {
    return c.json({ error: error.message, code: error.code }, error.statusCode);
  }
  return c.json({ error: error?.message || fallback }, 400);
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
        const resolution = await manager.resolveTenantFromHost(host);
        // Tenant identity only — never the mapping or its token.
        return c.json({
          data: {
            tenantId: resolution.tenantId,
            type: resolution.type,
            domain: resolution.domain,
            subdomain: resolution.subdomain,
          },
        });
      });
      api.get("/domains", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenantId = resolvedTenantId(c);
        if (tenantId === undefined) return c.json({ error: "tenant must be resolved from request context" }, 403);
        const list = manager.listDomains(tenantId);
        return c.json({ data: list.map((m) => serializeMapping(m)), total: list.length });
      });
      api.post("/domains", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const body = await c.req.json().catch(() => ({}));
        const tenantId = resolvedTenantId(c);
        if (!body.domain || tenantId === undefined) return c.json({ error: "domain is required and tenant must be resolved from request context" }, 400);
        try {
          // Only domain/isPrimary are read from the client. `type` and
          // `status` are derived server-side; a supplied value is ignored.
          const mapping = await manager.registerDomain({
            domain: body.domain,
            isPrimary: body.isPrimary === true,
            tenantId,
          });
          return c.json({ data: serializeMapping(mapping, true) }, 201);
        } catch (error: any) {
          return errorResponse(c, error, "Failed to register domain.");
        }
      });
      api.post("/domains/:id/verify", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenantId = resolvedTenantId(c);
        if (tenantId === undefined) return c.json({ error: "tenant must be resolved from request context" }, 403);
        try {
          const result = await manager.verifyDomain(c.req.param("id"), tenantId);
          return c.json({ verified: result.verified, data: serializeMapping(result.mapping), error: result.error });
        } catch (error: any) {
          return errorResponse(c, error, "Verification failed.");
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
        return c.json({ data: serializeMapping(updated) });
      });
      api.delete("/domains/:id", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenantId = resolvedTenantId(c);
        if (tenantId === undefined) return c.json({ error: "tenant must be resolved from request context" }, 403);
        const removed = await manager.removeDomain(c.req.param("id"), tenantId);
        if (!removed) return c.json({ error: "Domain not found" }, 404);
        return c.json({ success: true });
      });
    },
  };
}
