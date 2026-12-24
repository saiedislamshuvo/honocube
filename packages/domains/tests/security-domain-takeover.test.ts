import { describe, it, expect } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "@honocube/api";
import { createDomainManager, createDomainsPlugin, normalizeDomain } from "../src/index.js";
import { createDrizzleTenantDomainStore } from "../src/drizzle.js";
import { declareTenantDomainTable } from "../src/schema/sqlite.js";
import { createPersistentDomainManager } from "../src/manager.js";

describe("C1 domain takeover", () => {
  it("re-registering another tenant's domain conflicts instead of overwriting", async () => {
    const manager = createDomainManager({ rootDomain: "example.com" });
    const victim = manager.registerDomain({ tenantId: "tenant-a", domain: "victim.example.com" });
    expect(victim.status).toBe("active");

    expect(() =>
      manager.registerDomain({ tenantId: "tenant-b", domain: "victim.example.com" })
    ).toThrowError(expect.objectContaining({ code: "DOMAIN_CONFLICT", statusCode: 409 }));
    // Normalization variants collide too.
    expect(() =>
      manager.registerDomain({ tenantId: "tenant-b", domain: "VICTIM.example.COM." })
    ).toThrowError(expect.objectContaining({ code: "DOMAIN_CONFLICT" }));
    // Even the owner re-registering is a conflict, not a silent reset.
    expect(() =>
      manager.registerDomain({ tenantId: "tenant-a", domain: "victim.example.com" })
    ).toThrowError(expect.objectContaining({ code: "DOMAIN_CONFLICT" }));

    expect((await manager.resolveTenantFromHost("victim.example.com")).tenantId).toBe("tenant-a");
  });

  it("derives type server-side: forced subdomain activation is impossible", async () => {
    const manager = createDomainManager({ rootDomain: "example.com" });
    // Client-supplied type/status are not part of the input and are ignored.
    const forced = manager.registerDomain({
      tenantId: "tenant-b",
      domain: "shop.victimcorp.com",
      type: "subdomain",
      status: "active",
    } as any);
    expect(forced.type).toBe("custom_domain");
    expect(forced.status).toBe("pending");
    expect(forced.sslStatus).not.toBe("active");
    expect(forced.verifiedAt).toBeUndefined();
    expect((await manager.resolveTenantFromHost("shop.victimcorp.com")).tenantId).toBe(null);

    // The root itself and nested root names cannot be claimed.
    expect(() => manager.registerDomain({ tenantId: "tenant-b", domain: "example.com" }))
      .toThrowError(expect.objectContaining({ code: "DOMAIN_RESERVED" }));
    expect(() => manager.registerDomain({ tenantId: "tenant-b", domain: "www.example.com" }))
      .toThrowError(expect.objectContaining({ code: "DOMAIN_RESERVED" }));
    expect(() => manager.registerDomain({ tenantId: "tenant-b", domain: "a.b.example.com" }))
      .toThrowError(expect.objectContaining({ code: "DOMAIN_INVALID" }));
    // Reserved single labels are refused even though they are under root.
    expect(() => manager.registerDomain({ tenantId: "tenant-b", domain: "api.example.com" }))
      .toThrowError(expect.objectContaining({ code: "DOMAIN_RESERVED" }));
    // A genuine single-label subdomain still activates.
    const sub = manager.registerDomain({ tenantId: "tenant-b", domain: "acme.example.com" });
    expect(sub.type).toBe("subdomain");
    expect(sub.status).toBe("active");
  });

  it("validates labels and normalizes IDNA/case/trailing dot", () => {
    expect(normalizeDomain("  Portal.ACME.com. ")).toBe("portal.acme.com");
    expect(normalizeDomain("münchen.de")).toBe("xn--mnchen-3ya.de");
    expect(normalizeDomain("xn--mnchen-3ya.de")).toBe("xn--mnchen-3ya.de");
    for (const bad of [
      "", " ", "*.example.com", "exa mple.com", "under_score.com", "-bad.com",
      "bad-.com", "a..com", "singlelabel", "https://example.com", "example.com:8080",
      "example.com/path", "127.0.0.1", `${"a".repeat(64)}.com`, "example.123",
    ]) {
      expect(() => normalizeDomain(bad), bad)
        .toThrowError(expect.objectContaining({ code: "DOMAIN_INVALID" }));
    }
    const manager = createDomainManager();
    manager.registerDomain({ tenantId: "a", domain: "münchen.de" });
    expect(() => manager.registerDomain({ tenantId: "b", domain: "xn--mnchen-3ya.de" }))
      .toThrowError(expect.objectContaining({ code: "DOMAIN_CONFLICT" }));
  });

  it("mints >=128-bit crypto verification tokens, unique per domain", () => {
    const manager = createDomainManager();
    const one = manager.registerDomain({ tenantId: "a", domain: "one.example.org" });
    const two = manager.registerDomain({ tenantId: "a", domain: "two.example.org" });
    for (const mapping of [one, two]) {
      const token = mapping.verificationToken.replace("honocube-verify-", "");
      expect(token).toMatch(/^[0-9a-f]{64}$/); // 256 bits
    }
    expect(one.verificationToken).not.toBe(two.verificationToken);
  });

  it("listDomains without a tenant returns nothing, never all tenants", () => {
    const manager = createDomainManager();
    manager.registerDomain({ tenantId: "a", domain: "a.example.org" });
    manager.registerDomain({ tenantId: "b", domain: "b.example.org" });
    expect(manager.listDomains()).toEqual([]);
    expect(manager.listDomains(undefined)).toEqual([]);
    expect(manager.listDomains("a")).toHaveLength(1);
  });

  it("verify/remove are tenant-scoped when a tenant is given", async () => {
    const manager = createDomainManager({ verifyDns: async () => ({ verified: true }) });
    const mapping = manager.registerDomain({ tenantId: "tenant-a", domain: "portal.acme.com" });
    await expect(manager.verifyDomain(mapping.id, "tenant-b"))
      .rejects.toMatchObject({ code: "DOMAIN_NOT_FOUND" });
    expect(manager.removeDomain(mapping.id, "tenant-b")).toBe(false);
    expect(manager.getDomain(mapping.id)).toBeTruthy();
    const ok = await manager.verifyDomain(mapping.id, "tenant-a");
    expect(ok.verified).toBe(true);
    expect(manager.removeDomain(mapping.id, "tenant-a")).toBe(true);
  });

  it("plugin: ignores client type, scopes verify/delete/list, resolve leaks no token", async () => {
    const app = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
      plugins: [
        createDomainsPlugin({
          public: true,
          manager: createDomainManager({
            rootDomain: "example.com",
            verifyDns: async () => ({ verified: true }),
          }),
          authorize: async () => true,
        }),
      ],
    });
    const api = app.defineApi({});
    const as = (tenant?: string) => ({
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    });

    const create = await api.request("/domains", {
      method: "POST",
      headers: as("tenant-a"),
      body: JSON.stringify({ domain: "shop.victimcorp.com", type: "subdomain", status: "active" }),
    });
    expect(create.status).toBe(201);
    const created: any = await create.json();
    expect(created.data.type).toBe("custom_domain");
    expect(created.data.status).toBe("pending");
    // Token is returned to the owning tenant at creation only.
    expect(created.data.verificationToken).toMatch(/^honocube-verify-[0-9a-f]{64}$/);
    const id = created.data.id;

    // Takeover attempt by tenant B conflicts.
    const takeover = await api.request("/domains", {
      method: "POST",
      headers: as("tenant-b"),
      body: JSON.stringify({ domain: "SHOP.victimcorp.com." }),
    });
    expect(takeover.status).toBe(409);
    expect(((await takeover.json()) as any).code).toBe("DOMAIN_CONFLICT");

    // Tenant B cannot verify, delete, or list tenant A's domain.
    expect((await api.request(`/domains/${id}/verify`, { method: "POST", headers: as("tenant-b") })).status).toBe(404);
    expect((await api.request(`/domains/${id}`, { method: "DELETE", headers: as("tenant-b") })).status).toBe(404);
    const listB: any = await (await api.request("/domains", { headers: as("tenant-b") })).json();
    expect(listB.data).toHaveLength(0);

    // Unresolved tenant cannot list (never all-tenants).
    expect((await api.request("/domains", { headers: as() })).status).toBe(403);

    // Owner list carries no token (nor the TXT record embedding it).
    const listA: any = await (await api.request("/domains", { headers: as("tenant-a") })).json();
    expect(listA.data).toHaveLength(1);
    expect(JSON.stringify(listA)).not.toContain(created.data.verificationToken);

    // Resolve answers tenant identity only.
    await api.request(`/domains/${id}/verify`, { method: "POST", headers: as("tenant-a") });
    const resolve: any = await (await api.request("/domains/resolve?host=shop.victimcorp.com", { headers: as("tenant-b") })).json();
    expect(resolve.data.tenantId).toBe("tenant-a");
    expect(resolve.data.mapping).toBeUndefined();
    expect(JSON.stringify(resolve)).not.toContain("verificationToken");
    expect(JSON.stringify(resolve)).not.toContain(created.data.verificationToken);
  });

  it("store unique index backstops races and maps to DOMAIN_CONFLICT", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(readFileSync(join(__dirname, "../schema/sqlite.sql"), "utf8"));
    const store = createDrizzleTenantDomainStore({ db, table: declareTenantDomainTable() });

    const first = await createPersistentDomainManager({ store, rootDomain: "example.com" });
    await first.registerDomain({ tenantId: "tenant-a", domain: "victim.example.com" });

    // A second instance with a stale snapshot loses at the store.
    const stale = await createPersistentDomainManager({ store, rootDomain: "example.com" });
    await stale.hydrate();
    // Simulate staleness by registering through a manager that never saw it:
    const blindStoreManager = await createPersistentDomainManager({
      store: { ...store, list: async () => [] },
      rootDomain: "example.com",
    });
    await expect(
      blindStoreManager.registerDomain({ tenantId: "tenant-b", domain: "victim.example.com" })
    ).rejects.toMatchObject({ code: "DOMAIN_CONFLICT" });
    // Rolled back in memory: the loser never resolves the domain.
    expect((await blindStoreManager.resolveTenantFromHost("victim.example.com")).tenantId).toBe(null);
    expect((await stale.resolveTenantFromHost("victim.example.com")).tenantId).toBe("tenant-a");
  });
});
