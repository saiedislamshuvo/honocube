import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { getClientIp, isTrustProxy } from "../../src/http/request-info.js";
import { createTestDb, posts } from "../fixtures/db.js";

/** Minimal domain-manager port: host -> tenant, as @honocube/domains provides. */
const domainManager = {
  resolveTenantFromHost: async (host: string) => {
    const clean = host.split(":")[0]?.toLowerCase();
    if (clean === "a.example.com") return { tenantId: "org_a", type: "subdomain", domain: clean };
    if (clean === "victim.example.com") return { tenantId: "org_b", type: "subdomain", domain: clean };
    return { tenantId: null, type: "root", domain: clean ?? "" };
  },
};

async function setup(tenancy: any, getContext?: (c: any) => any) {
  const { adapter } = await createTestDb();
  await adapter.insert(posts, { title: "A post", tenantId: "org_a" });
  await adapter.insert(posts, { title: "B secret", tenantId: "org_b" });
  const app = createApp({ adapter, tenancy, getContext });
  return app.defineResource({
    public: true,
    name: "posts",
    table: posts,
    validator: z.object({ title: z.string(), tenantId: z.string().optional() }),
  });
}

const titles = async (res: Response) => {
  const json: any = await res.json();
  return (json.data ?? []).map((row: any) => row.title);
};

describe("H1 forwarded-host trust", () => {
  it("ignores x-forwarded-host by default: no tenant spoofing", async () => {
    const resource = await setup({
      field: "tenantId",
      resolve: () => "org_a",
      domainManager,
    });
    const res = await resource.request("/", {
      headers: { host: "api.example.com", "x-forwarded-host": "victim.example.com" },
    });
    expect(res.status).toBe(200);
    expect(await titles(res)).toEqual(["A post"]);
  });

  it("forwarded host alone does not resolve a tenant without trustProxy", async () => {
    const resource = await setup({
      field: "tenantId",
      resolve: () => null,
      domainManager,
    });
    const res = await resource.request("/", {
      headers: { host: "api.example.com", "x-forwarded-host": "victim.example.com" },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("TENANT_REQUIRED");
  });

  it("honours x-forwarded-host only with trustProxy: true", async () => {
    // Membership evidence (appContext) authorizes the forwarded host's
    // tenant; trustProxy decides whether the header is read at all.
    const resource = await setup(
      {
        field: "tenantId",
        resolve: () => null,
        domainManager,
        trustProxy: true,
      },
      () => ({ tenantIds: ["org_a", "org_b"] })
    );
    const res = await resource.request("/", {
      headers: { host: "internal.local", "x-forwarded-host": "victim.example.com" },
    });
    expect(res.status).toBe(200);
    expect(await titles(res)).toEqual(["B secret"]);
  });

  it("host alone never adopts a tenant without membership evidence (fail closed)", async () => {
    const resource = await setup({
      field: "tenantId",
      resolve: () => null,
      domainManager,
    });
    const res = await resource.request("/", { headers: { host: "victim.example.com" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("TENANT_MEMBERSHIP_REQUIRED");
  });

  it("forwarded host alone also fails closed even with trustProxy: true", async () => {
    const resource = await setup({
      field: "tenantId",
      resolve: () => null,
      domainManager,
      trustProxy: true,
    });
    const res = await resource.request("/", {
      headers: { host: "internal.local", "x-forwarded-host": "victim.example.com" },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("TENANT_MEMBERSHIP_REQUIRED");
  });

  it("membership evidence selects among member tenants via the host", async () => {
    const resource = await setup(
      { field: "tenantId", resolve: () => null, domainManager },
      () => ({ user: { tenantIds: ["org_a", "org_b"] } })
    );
    const res = await resource.request("/", { headers: { host: "victim.example.com" } });
    expect(res.status).toBe(200);
    expect(await titles(res)).toEqual(["B secret"]);
  });

  it("host selects, membership authorizes: mismatch is 403", async () => {
    const resource = await setup({
      field: "tenantId",
      resolve: () => "org_a",
      domainManager,
    });
    const mismatch = await resource.request("/", { headers: { host: "victim.example.com" } });
    expect(mismatch.status).toBe(403);
    expect(((await mismatch.json()) as any).error.code).toBe("TENANT_HOST_MISMATCH");

    const match = await resource.request("/", { headers: { host: "a.example.com" } });
    expect(match.status).toBe(200);
    expect(await titles(match)).toEqual(["A post"]);
  });

  it("appContext membership also authorizes the host tenant", async () => {
    const resource = await setup(
      { field: "tenantId", resolve: () => null, domainManager },
      () => ({ tenantId: "org_a" })
    );
    const res = await resource.request("/", { headers: { host: "victim.example.com" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("TENANT_HOST_MISMATCH");
  });

  it("forwarded IP headers are honoured only under trustProxy", () => {
    const headers: Record<string, string> = {
      "cf-connecting-ip": "203.0.113.9",
      "x-forwarded-for": "198.51.100.7, 10.0.0.1",
      "x-real-ip": "192.0.2.4",
    };
    const c: any = { req: { header: (name: string) => headers[name] } };
    expect(getClientIp(c)).toBeNull();
    expect(getClientIp(c, { trustProxy: false })).toBeNull();
    expect(getClientIp(c, { trustProxy: true })).toBe("203.0.113.9");
    expect(isTrustProxy({})).toBe(false);
    expect(isTrustProxy({ tenancy: {} })).toBe(false);
    expect(isTrustProxy({ tenancy: { trustProxy: true } })).toBe(true);
    expect(isTrustProxy({ trustProxy: true })).toBe(true);
    expect(isTrustProxy({ trustProxy: true, tenancy: { trustProxy: false } })).toBe(false);
  });
});
