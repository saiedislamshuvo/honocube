import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import {
  createDomainsPlugin,
  createDomainManager,
  createCloudflareDomainHost,
  createVpsDomainHost,
} from "../src/index.js";

/** In-memory Cloudflare Custom Hostnames API double (no live credentials). */
function fakeCloudflare() {
  const hosts = new Map<string, any>();
  const calls: Array<{ method: string; url: string; body?: any }> = [];
  let seq = 0;
  const fetchFn = async (url: string, init: any = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: String(url), body });
    const json = (result: any, status = 200) => ({
      ok: status < 300,
      status,
      json: async () => ({ success: status < 300, result, errors: status < 300 ? [] : [{ message: "not found" }] }),
    });
    const path = new URL(String(url)).pathname;
    if (method === "POST" && path.endsWith("/custom_hostnames")) {
      const host = {
        id: `cf_${++seq}`,
        hostname: body.hostname,
        status: "pending",
        ssl: { status: "pending_validation", validation_records: [{ txt_name: `_acme.${body.hostname}`, txt_value: "cf-token" }] },
        ownership_verification: { type: "txt", name: `_cf.${body.hostname}`, value: "own-token" },
      };
      hosts.set(host.id, host);
      return json(host);
    }
    if (method === "GET" && path.endsWith("/custom_hostnames")) {
      const hostname = new URL(String(url)).searchParams.get("hostname");
      return json([...hosts.values()].filter((h) => h.hostname === hostname));
    }
    const id = path.split("/").pop()!;
    const host = hosts.get(id);
    if (!host) return json(null, 404);
    if (method === "DELETE") { hosts.delete(id); return json({ id }); }
    return json(host);
  };
  return { fetchFn: fetchFn as any, hosts, calls };
}

describe("domain host adapters — Cloudflare + VPS", () => {
  it("cloudflare adapter add/status/remove against the Custom Hostnames API shape", async () => {
    const cf = fakeCloudflare();
    const adapter = createCloudflareDomainHost({
      zoneId: "zone1", apiToken: "secret-token", fallbackOrigin: "fallback.example.com", fetch: cf.fetchFn,
    });
    const manager = createDomainManager({ rootDomain: "example.com" });
    const mapping = manager.registerDomain({ tenantId: "t1", domain: "portal.acme.com" });

    const added = await adapter.add(mapping);
    expect(added.status).toBe("pending");
    expect(added.providerId).toBe("cf_1");
    expect(added.dnsRecords?.map((r) => r.type)).toEqual(["CNAME", "TXT", "TXT"]);
    // Idempotent: second add finds the existing hostname, no duplicate POST.
    await adapter.add({ ...mapping, hostId: added.providerId });
    expect(cf.calls.filter((c) => c.method === "POST")).toHaveLength(1);

    cf.hosts.get("cf_1").status = "active";
    cf.hosts.get("cf_1").ssl.status = "active";
    const active = await adapter.status({ ...mapping, hostId: "cf_1" });
    expect(active.status).toBe("active");
    expect(active.sslStatus).toBe("active");

    await adapter.remove({ ...mapping, hostId: "cf_1" });
    expect(cf.hosts.size).toBe(0);
    await adapter.remove({ ...mapping, hostId: "cf_1" }); // already gone: tolerated
  });

  it("plugin runs custom domains through the adapter and keeps tenant scope", async () => {
    const cf = fakeCloudflare();
    let tenant = "t1";
    const app = createApp({
      adapter: {} as any,
      getContext: () => ({ tenantId: tenant }),
      plugins: [createDomainsPlugin({
        manager: createDomainManager({ rootDomain: "example.com" }),
        authorize: async () => true,
        hostAdapter: createCloudflareDomainHost({ zoneId: "z", apiToken: "tok", fetch: cf.fetchFn }),
        hostCheckSecret: "proxy-secret",
      })],
    });
    const api = app.defineApi({});
    const create = await api.request("/domains", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "portal.acme.com" }),
    });
    expect(create.status).toBe(201);
    const created: any = await create.json();
    expect(created.data.hostProvider).toBe("cloudflare");
    expect(created.data.hostId).toBe("cf_1");
    expect(created.data.status).toBe("pending");

    // Proxy approval: registered pending host approved with secret only.
    expect((await api.request("/domains/host-check?domain=portal.acme.com")).status).toBe(403);
    const check = await api.request("/domains/host-check?domain=portal.acme.com&secret=proxy-secret");
    expect(check.status).toBe(200);
    expect(await check.json()).toEqual({ approved: true });
    expect((await api.request("/domains/host-check?domain=evil.com&secret=proxy-secret")).status).toBe(404);

    cf.hosts.get("cf_1").status = "active";
    cf.hosts.get("cf_1").ssl.status = "active";
    const verify: any = await (await api.request(`/domains/${created.data.id}/verify`, { method: "POST" })).json();
    expect(verify.verified).toBe(true);
    expect(verify.data.status).toBe("active");
    expect(verify.data.verificationToken).toBeUndefined();

    // Another tenant cannot status or delete it.
    tenant = "t2";
    expect((await api.request(`/domains/${created.data.id}/status`)).status).toBe(404);
    expect((await api.request(`/domains/${created.data.id}`, { method: "DELETE" })).status).toBe(404);
    expect(cf.hosts.size).toBe(1);

    tenant = "t1";
    expect((await api.request(`/domains/${created.data.id}`, { method: "DELETE" })).status).toBe(200);
    expect(cf.hosts.size).toBe(0);
  });

  it("vps adapter gives DNS instructions and verifies honestly", async () => {
    const manager = createDomainManager({ rootDomain: "example.com" });
    const mapping = manager.registerDomain({ tenantId: "t1", domain: "shop.acme.com" });
    const noDns = createVpsDomainHost({ target: "203.0.113.10" });
    const added = await noDns.add(mapping);
    expect(added.dnsRecords?.[0]).toMatchObject({ type: "A", value: "203.0.113.10" });
    const pending = await noDns.verify(mapping);
    expect(pending.status).toBe("pending");
    expect(pending.error).toContain("requires a provider");

    const withDns = createVpsDomainHost({ target: "vps.example.com", verifyDns: async () => ({ verified: true }) });
    expect((await withDns.add(mapping)).dnsRecords?.[0].type).toBe("CNAME");
    expect((await withDns.verify(mapping)).status).toBe("active");
    await withDns.remove(mapping);
  });

  it("approveHost refuses unknown and failed hosts, updateDomain cannot re-home", async () => {
    const manager = createDomainManager({ rootDomain: "example.com" });
    const mapping = manager.registerDomain({ tenantId: "t1", domain: "a.acme.com" });
    expect(manager.approveHost("a.acme.com")).toBe(true);
    expect(manager.approveHost("nope.acme.com")).toBe(false);
    expect(manager.updateDomain({ ...mapping, tenantId: "t2" })).toBeUndefined();
    const failed = manager.updateDomain({ ...mapping, status: "failed" });
    expect(failed?.status).toBe("failed");
    expect(manager.approveHost("a.acme.com")).toBe(false);
  });
});
