import type { Plugin, PluginContext, DomainManager, DomainMapping, DomainHostAdapter, DomainHostResult, PluginAuthorizeContext, RuntimeKind, RuntimeStateConfig } from "@honocube/contracts";
import { guardPluginApp, DomainError, requireTenant, assertStoreChoice } from "@honocube/contracts";
import { createDomainManager } from "./base-manager.js";
import { createPersistentDomainManager } from "./manager.js";
import type { PersistentDomainManager, PersistentDomainManagerOptions } from "./manager.js";

export type DomainsPluginOptions = Omit<PersistentDomainManagerOptions, "store"> & {
  /**
   * Persistence — one of `store` or `manager` is required; there is
   * no implicit in-memory default (table-ports pattern, audit
   * precedent). Pass the Drizzle store from
   * `@honocube/domains/drizzle` (hydrated into a persistent manager),
   * your own store port, or `createDomainManager()` as an explicit
   * in-memory dev/test choice via `manager`.
   */
  store?: PersistentDomainManagerOptions["store"];
  manager?: PersistentDomainManager | DomainManager;
  /** Guards every /domains route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
  /**
   * Host provisioning adapter (Cloudflare for SaaS, generic VPS, or
   * your own). Custom-domain add/verify/status/remove run through it;
   * subdomains are system-managed and skip it. Without an adapter the
   * previous DNS-provider behaviour is unchanged.
   */
  hostAdapter?: DomainHostAdapter;
  /**
   * Enables `GET /domains/host-check?domain=…` for reverse proxies
   * (Caddy on-demand TLS ask, Nginx auth_request). The caller must
   * present this secret as `x-host-check-secret` header or `secret`
   * query parameter; without it the route answers 404. The answer is
   * only `{ approved }` — never tenant identity.
   */
  hostCheckSecret?: string;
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

export function createDomainsPlugin(options: DomainsPluginOptions): Plugin {
  if (!options?.manager && !options?.store) {
    throw new Error(
      `createDomainsPlugin: store or manager is required — there is no ` +
        `implicit in-memory default. Pass the Drizzle store from ` +
        `"@honocube/domains/drizzle", your own store port, or ` +
        `createDomainManager() as an explicit in-memory dev/test choice.`
    );
  }
  const { manager: provided, authorize, public: publicAccess, runtime, state, hostAdapter, hostCheckSecret, ...config } = options;
  // Placeholder until ensureManager() hydrates the persistent manager
  // from the provided store on first route use.
  let manager: PersistentDomainManager | DomainManager = provided ??
    createDomainManager(config);
  // Fail-fast defaults (P0.6): a provided memory manager is explicit:
  // allowed with a warning under workers/node-multi. A provided
  // store is the persistent path and needs no assertion.
  const assertManager = (rt?: RuntimeKind, st?: RuntimeStateConfig) => {
    if (provided) {
      assertStoreChoice({ concern: "domains.manager", store: provided, runtime: rt, state: st });
    }
  };
  if (runtime !== undefined || state !== undefined) assertManager(runtime, state);
  let pending: Promise<PersistentDomainManager | DomainManager> | undefined = provided
    ? Promise.resolve(provided)
    : undefined;

  const ensureManager = () => {
    if (!pending && config.store) pending = createPersistentDomainManager({ ...config, store: config.store });
    return pending;
  };

  const hostCheckAuthorized = (c: any) => {
    if (!hostCheckSecret) return false;
    const presented = c.req.header("x-host-check-secret") || c.req.query("secret") || "";
    if (presented.length !== hostCheckSecret.length) return false;
    let diff = 0;
    for (let i = 0; i < presented.length; i++) diff |= presented.charCodeAt(i) ^ hostCheckSecret.charCodeAt(i);
    return diff === 0;
  };
  const authorization = {
    authorize: async (c: any, appContext: any, context: PluginAuthorizeContext) => {
      // Reverse proxies cannot carry tenant auth; the shared secret is
      // the credential, and only for the approval route.
      if (context.path.endsWith("/domains/host-check")) return hostCheckAuthorized(c);
      return authorize ? authorize(c, appContext, context) : publicAccess === true;
    },
    public: false,
    message: "Unauthorized to manage custom domains.",
  };

  const applyHostResult = async (mapping: DomainMapping, result: DomainHostResult): Promise<DomainMapping> => {
    const now = new Date().toISOString();
    const updated: DomainMapping = {
      ...mapping,
      hostProvider: hostAdapter?.name,
      hostId: result.providerId ?? mapping.hostId,
      hostStatus: result.status,
      dnsRecords: result.dnsRecords ?? mapping.dnsRecords,
      sslStatus: result.sslStatus ?? mapping.sslStatus,
      status: result.status === "active" ? "active" : result.status === "failed" ? "failed" : "pending",
      verifiedAt: result.status === "active" ? mapping.verifiedAt || now : mapping.verifiedAt,
      error: result.error,
      updatedAt: now,
    };
    return (await manager.updateDomain(updated)) ?? updated;
  };

  return {
    name: "domains",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/domains" }] },
    permissions: ["domains:manage"],
    authorization,
    register(ctx: PluginContext) {
      assertManager(ctx.runtime ?? runtime, ctx.state ?? state);
      const api = guardPluginApp(ctx.app, authorization, "domains");
      api.get("/domains/host-check", async (c: any) => {
        if (!hostCheckSecret || !hostCheckAuthorized(c)) return c.json({ error: "Not found" }, 404);
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const domain = c.req.query("domain") || c.req.query("host") || "";
        const approved = manager.approveHost(domain);
        return c.json({ approved }, approved ? 200 : 404);
      });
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
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        const list = manager.listDomains(tenant.tenantId);
        return c.json({ data: list.map((m) => serializeMapping(m)), total: list.length });
      });
      api.post("/domains", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json().catch(() => ({}));
        if (!body.domain) return c.json({ error: "domain is required" }, 400);
        const tenantId = tenant.tenantId;
        try {
          // Only domain/isPrimary are read from the client. `type` and
          // `status` are derived server-side; a supplied value is ignored.
          let mapping = await manager.registerDomain({
            domain: body.domain,
            isPrimary: body.isPrimary === true,
            tenantId,
          });
          if (hostAdapter && mapping.type === "custom_domain") {
            try {
              mapping = await applyHostResult(mapping, await hostAdapter.add(mapping));
            } catch (error: any) {
              // Mapping stays (tenant can retry verify/remove); the
              // failure is visible on it instead of a lost registration.
              mapping = await applyHostResult(mapping, {
                status: "failed",
                sslStatus: "failed",
                error: error?.message || "Host provisioning failed.",
              });
            }
          }
          return c.json({ data: serializeMapping(mapping, true) }, 201);
        } catch (error: any) {
          return errorResponse(c, error, "Failed to register domain.");
        }
      });
      api.post("/domains/:id/verify", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        try {
          const existing = manager.getDomain(c.req.param("id"));
          if (hostAdapter && existing && existing.type === "custom_domain" && String(existing.tenantId) === String(tenant.tenantId)) {
            const mapping = await applyHostResult(existing, await hostAdapter.verify(existing));
            return c.json({ verified: mapping.status === "active", data: serializeMapping(mapping), error: mapping.error });
          }
          const result = await manager.verifyDomain(c.req.param("id"), tenant.tenantId);
          return c.json({ verified: result.verified, data: serializeMapping(result.mapping), error: result.error });
        } catch (error: any) {
          return errorResponse(c, error, "Verification failed.");
        }
      });
      api.get("/domains/:id/status", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        const existing = manager.getDomain(c.req.param("id"));
        if (!existing || String(existing.tenantId) !== String(tenant.tenantId)) {
          return c.json({ error: "Domain not found" }, 404);
        }
        try {
          const mapping = hostAdapter && existing.type === "custom_domain"
            ? await applyHostResult(existing, await hostAdapter.status(existing))
            : existing;
          return c.json({ data: serializeMapping(mapping) });
        } catch (error: any) {
          return errorResponse(c, error, "Status check failed.");
        }
      });
      api.post("/domains/:id/primary", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        await c.req.json().catch(() => ({}));
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        const updated = await manager.setPrimaryDomain(tenant.tenantId, c.req.param("id"));
        if (!updated) return c.json({ error: "Domain not found" }, 404);
        return c.json({ data: serializeMapping(updated) });
      });
      api.delete("/domains/:id", async (c: any) => {
        const resolvedManager = await ensureManager();
        if (resolvedManager) manager = resolvedManager;
        const tenant = requireTenant(c);
        if (!tenant.ok) return tenant.response;
        const existing = manager.getDomain(c.req.param("id"));
        if (!existing || String(existing.tenantId) !== String(tenant.tenantId)) {
          return c.json({ error: "Domain not found" }, 404);
        }
        if (hostAdapter && existing.type === "custom_domain") {
          try {
            await hostAdapter.remove(existing);
          } catch (error: any) {
            // Keep the mapping when the host still serves the domain.
            return c.json({ error: error?.message || "Host removal failed." }, 502);
          }
        }
        const removed = await manager.removeDomain(c.req.param("id"), tenant.tenantId);
        if (!removed) return c.json({ error: "Domain not found" }, 404);
        return c.json({ success: true });
      });
    },
  };
}
