import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

const schema = z.object({ title: z.string(), tenantId: z.string().optional() });

function seeded() {
  const cached: Record<string, any> = {};
  return (adapter: any) => seededOnce(adapter, cached);
}
async function seededOnce(adapter: any, _cache: any) {
  await adapter.insert(posts, { title: "Parent secret", tenantId: "parent" });
  await adapter.insert(posts, { title: "Child secret", tenantId: "child" });
}

describe("Subsidiary expansion authorization (issue #332)", () => {
  it("rejects expansion on ordinary tenant resources without master-data declaration", async () => {
    const { adapter } = await createTestDb();
    await seededOnce(adapter, {});
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: { getSubsidiaryIds: () => ["child"] },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema });
    const res = await resource.request("/?includeSubsidiaries=true");
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("SUBSIDIARY_EXPANSION_DENIED");
    const unexpanded = await resource.request("/");
    const body: any = await unexpanded.json();
    expect(body.data.map((r: any) => r.title)).toEqual(["Parent secret"]);
  });

  it("allows declared master-data reads when the policy grants expansion", async () => {
    const { adapter } = await createTestDb();
    await seededOnce(adapter, {});
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: {
          getSubsidiaryIds: () => ["child"],
          authorizeSubsidiaryExpansion: () => true,
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema,
      tenancy: { inheritFromParent: true },
    });
    const res = await resource.request("/?includeSubsidiaries=true");
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data).toHaveLength(2);
    expect(body.data.map((r: any) => r.title)).toEqual(expect.arrayContaining(["Parent secret", "Child secret"]));
  });

  it("denies expansion when the policy explicitly refuses the caller", async () => {
    const { adapter } = await createTestDb();
    await seededOnce(adapter, {});
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => "parent",
        hierarchy: {
          getSubsidiaryIds: () => ["child"],
          authorizeSubsidiaryExpansion: () => false,
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema,
      tenancy: { inheritFromParent: true },
    });
    const res = await resource.request("/?includeSubsidiaries=true");
    expect(res.status).toBe(403);
  });

  it("preserves write isolation even when hierarchy read expansion is allowed", async () => {
    const { adapter } = await createTestDb();
    await seededOnce(adapter, {});
    const app = createApp({
      adapter,
      tenancy: {
        field: "tenantId",
        resolve: () => ["parent"],
        hierarchy: {
          getSubsidiaryIds: () => ["child"],
          authorizeSubsidiaryExpansion: () => true,
        },
      },
    });
    const resource = app.defineResource({ public: true, name: "posts", table: posts, validator: schema,
      tenancy: { inheritFromParent: true },
    });
    const res = await resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Injected", tenantId: "child" }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("TENANT_ACCESS_DENIED");
  });
});
