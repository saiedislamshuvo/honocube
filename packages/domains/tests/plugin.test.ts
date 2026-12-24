import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import {
  createDomainsPlugin,
  createDomainManager,
  isValidDomain,
} from "../src/index.js";

describe("createDomainsPlugin — manager, honest DNS, routes (Issue #252)", () => {
  it("registers domains and refuses verification without a provider (1.8)", async () => {
    const manager = createDomainManager();
    const mapping = manager.registerDomain({ tenantId: "t1", domain: "portal.acme.com" });
    expect(mapping.status).toBe("pending");
    expect(isValidDomain("portal.acme.com")).toBe(true);

    const result = await manager.verifyDomain(mapping.id);
    expect(result.verified).toBe(false);
    expect(result.error).toContain("DNS verification requires a provider");
    expect(result.mapping.status).toBe("pending");
  });

  it("verifies with a DnsProviderPort and reports failures honestly", async () => {
    const okManager = createDomainManager({ verifyDns: async () => ({ verified: true }) });
    const m = okManager.registerDomain({ tenantId: "t1", domain: "a.example.com" });
    const ok = await okManager.verifyDomain(m.id);
    expect(ok.verified).toBe(true);
    expect(ok.mapping.status).toBe("active");

    const badManager = createDomainManager({
      verifyDns: async () => ({ verified: false, error: "TXT record not found" }),
    });
    const m2 = badManager.registerDomain({ tenantId: "t1", domain: "b.example.com" });
    const bad = await badManager.verifyDomain(m2.id);
    expect(bad.verified).toBe(false);
    expect(bad.mapping.error).toBe("TXT record not found");
  });

  it("resolves only registered verified tenant hosts, never fabricates ownership", async () => {
    const manager = createDomainManager({
      rootDomain: "honocube.app",
      verifyDns: async () => ({ verified: true }),
    });
    manager.registerDomain({ tenantId: "tenant_custom", domain: "portal.custom.com" });
    await manager.verifyDomain("portal.custom.com");
    const custom = await manager.resolveTenantFromHost("portal.custom.com");
    expect(custom.tenantId).toBe("tenant_custom");
    manager.registerDomain({ tenantId: "tenant_acme", domain: "acme.honocube.app" });
    const sub = await manager.resolveTenantFromHost("acme.honocube.app");
    expect(sub.tenantId).toBe("tenant_acme");
    expect((await manager.resolveTenantFromHost("other.honocube.app")).tenantId).toBe(null);
    expect(manager.isReservedSubdomain("api")).toBe(true);
  });

  it("serves the /domains admin routes and guards them", async () => {
    const app = createApp({
      adapter: {} as any,
      // Tenant scope resolves from context, never query/body (phase 2).
      getContext: () => ({ tenantId: "t9" }),
      plugins: [
        createDomainsPlugin({ public: true,
          manager: createDomainManager({
            rootDomain: "honocube.app",
            verifyDns: async () => ({ verified: true }),
          }),
          authorize: async () => true,
        }),
      ],
    });
    const api = app.defineApi({});

    const create = await api.request("/domains", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "store.xyz.com", isPrimary: true }),
    });
    expect(create.status).toBe(201);
    const created: any = await create.json();
    await api.request(`/domains/${created.data.id}/verify`, { method: "POST" });
    expect(((await (await api.request("/domains")).json()) as any).data).toHaveLength(1);

    const resolve = await api.request("/domains/resolve?host=store.xyz.com");
    expect(((await resolve.json()) as any).data.tenantId).toBe("t9");

    const denyApp = createApp({
      adapter: {} as any,
      plugins: [createDomainsPlugin({ public: true, authorize: async () => false, manager: createDomainManager() })],
    });
    expect((await denyApp.defineApi({}).request("/domains")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const app = createApp({ adapter: {} as any });
    expect((await app.defineApi({}).request("/domains")).status).toBe(404);
  });
});
