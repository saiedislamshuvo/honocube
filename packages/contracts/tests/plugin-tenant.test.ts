import { describe, it, expect } from "vitest";
import {
  requireTenant,
  resolvePluginTenantId,
  tenantScope,
  singleTenantScope,
  SYSTEM_TENANT_SCOPE,
  SINGLE_TENANT_ID,
  tenantScopeMatches,
  tenantIdsEqual,
  assertNoCrossTenantId,
  assertTenantImmutable,
  PluginTenantConflictError,
  scopeForEventTenant,
  tenantScopeCondition,
} from "../src/plugin-tenant.js";
import { pluginAuthorizeActionFor, createPluginRouteGuard } from "../src/plugin.js";

const ctx = (appContext: any, vars: Record<string, any> = {}) => ({
  req: { method: "GET", path: "/webhooks" },
  get: (key: string) => (key === "appContext" ? appContext : vars[key]),
  json: (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
});

describe("requireTenant (C4)", () => {
  it("resolves tenant from context shapes, never query/body", () => {
    expect(resolvePluginTenantId(ctx({ tenantId: "a" }))).toBe("a");
    expect(resolvePluginTenantId(ctx({ tenant: { id: 7 } }))).toBe("7");
    expect(resolvePluginTenantId(ctx({ user: { tenantId: "u" } }))).toBe("u");
    expect(resolvePluginTenantId(ctx({}, { tenantId: "v" }))).toBe("v");
    expect(resolvePluginTenantId(ctx({ tenantIds: ["only"] }))).toBe("only");
  });

  it("unresolved or ambiguous multi-membership tenant is 403, never all/global", async () => {
    for (const appContext of [{}, { tenantId: "" }, { tenantId: null }, { tenantIds: ["a", "b"] }, { tenantIds: [] }]) {
      const result = requireTenant(ctx(appContext));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        expect(((await result.response.json()) as any).code).toBe("TENANT_REQUIRED");
      }
    }
  });

  it("the reserved single-tenant bucket cannot be presented as a real tenant", () => {
    expect(requireTenant(ctx({ tenantId: SINGLE_TENANT_ID })).ok).toBe(false);
  });

  it("single mode is an explicit opt-out bucket, incl. legacy rows", () => {
    const result = requireTenant(ctx({}), { mode: "single" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tenantId).toBe(SINGLE_TENANT_ID);
      expect(tenantScopeMatches(result.scope, undefined)).toBe(true);
      expect(tenantScopeMatches(result.scope, null)).toBe(true);
      expect(tenantScopeMatches(result.scope, "other-tenant")).toBe(false);
    }
    expect(singleTenantScope({ mode: "single", singleTenantId: "acme" }).tenantId).toBe("acme");
  });
});

describe("tenantScopeMatches / tenantIdsEqual", () => {
  it("strict equality; legacy global rows invisible in multi mode", () => {
    const a = tenantScope("a");
    expect(tenantScopeMatches(a, "a")).toBe(true);
    expect(tenantScopeMatches(a, "b")).toBe(false);
    expect(tenantScopeMatches(a, undefined)).toBe(false);
    expect(tenantScopeMatches(a, null)).toBe(false);
    expect(tenantScopeMatches(undefined, "a")).toBe(false);
    expect(tenantScopeMatches(SYSTEM_TENANT_SCOPE, "b")).toBe(true);
    expect(tenantScopeMatches("a", "a")).toBe(true);
  });

  it("event tenant equality: one side unstamped never matches (H7)", () => {
    expect(tenantIdsEqual("a", "a")).toBe(true);
    expect(tenantIdsEqual("a", "b")).toBe(false);
    expect(tenantIdsEqual(undefined, "b")).toBe(false);
    expect(tenantIdsEqual("a", undefined)).toBe(false);
    expect(tenantIdsEqual(undefined, undefined)).toBe(true);
    expect(tenantIdsEqual(null, "")).toBe(true);
  });

  it("scopeForEventTenant: unstamped event delivers nowhere in multi mode", () => {
    expect(scopeForEventTenant(undefined)).toBeUndefined();
    expect(scopeForEventTenant("a")?.tenantId).toBe("a");
    expect(scopeForEventTenant(undefined, { mode: "single" })?.tenantId).toBe(SINGLE_TENANT_ID);
  });
});

describe("id collision / tenant immutability", () => {
  it("cross-tenant id reuse throws 409; same-tenant does not", () => {
    expect(() => assertNoCrossTenantId("b", tenantScope("a"))).toThrow(PluginTenantConflictError);
    try {
      assertNoCrossTenantId("b", tenantScope("a"));
    } catch (error: any) {
      expect(error.status).toBe(409);
      expect(error.code).toBe("TENANT_ID_CONFLICT");
    }
    expect(() => assertNoCrossTenantId("a", tenantScope("a"))).not.toThrow();
    expect(() => assertNoCrossTenantId(undefined, tenantScope("a"))).not.toThrow();
  });

  it("tenant cannot be re-stamped by an update", () => {
    expect(() => assertTenantImmutable("a", "b")).toThrow(PluginTenantConflictError);
    expect(() => assertTenantImmutable("a", "a")).not.toThrow();
    expect(() => assertTenantImmutable("a", undefined)).not.toThrow();
    expect(() => assertTenantImmutable(undefined, "a")).toThrow(PluginTenantConflictError);
  });
});

describe("tenantScopeCondition (SQL predicate builder)", () => {
  const ops = {
    eq: (col: string, value: string) => `eq(${col},${value})`,
    or: (...conds: string[]) => `or(${conds.join(",")})`,
    isNull: (col: string) => `isNull(${col})`,
  };
  it("multi = strict eq, single = eq OR null, system = no predicate", () => {
    expect(tenantScopeCondition(tenantScope("a"), "tenant_id", ops)).toBe("eq(tenant_id,a)");
    // Single mode also matches legacy unstamped rows: NULL or the
    // empty-string sentinel NOT NULL tenant columns use.
    expect(tenantScopeCondition(singleTenantScope(), "tenant_id", ops)).toBe(
      `or(eq(tenant_id,${SINGLE_TENANT_ID}),isNull(tenant_id),eq(tenant_id,))`
    );
    expect(tenantScopeCondition(SYSTEM_TENANT_SCOPE, "tenant_id", ops)).toBeUndefined();
  });
});

describe("authorize action classification", () => {
  it("read/write/clear/send", () => {
    expect(pluginAuthorizeActionFor("GET", "/webhooks")).toBe("read");
    expect(pluginAuthorizeActionFor("POST", "/webhooks")).toBe("write");
    expect(pluginAuthorizeActionFor("DELETE", "/webhooks/1")).toBe("write");
    expect(pluginAuthorizeActionFor("POST", "/webhooks/deliveries/clear")).toBe("clear");
    expect(pluginAuthorizeActionFor("POST", "/audit-logs/clear")).toBe("clear");
    expect(pluginAuthorizeActionFor("POST", "/email-templates/x/send")).toBe("send");
    expect(pluginAuthorizeActionFor("POST", "/webhooks/test", "webhooks")).toBe("send");
    expect(pluginAuthorizeActionFor("POST", "/email-templates/x/render")).toBe("read");
    expect(pluginAuthorizeActionFor("POST", "/automations/test", "automation")).toBe("read");
    expect(pluginAuthorizeActionFor("POST", "/currencies/convert", "currency")).toBe("read");
    expect(pluginAuthorizeActionFor("POST", "/notifications/mark-all-read")).toBe("write");
  });

  it("guard passes action to authorize; two-arg hooks keep working", async () => {
    const seen: string[] = [];
    const guard = createPluginRouteGuard(
      {
        authorize: (_c: any, _app: any, context: any) => {
          seen.push(context.action);
          return context.action === "read";
        },
      },
      "webhooks"
    );
    const read = await guard({ ...ctx({}), req: { method: "GET", path: "/webhooks" } } as any);
    expect(read).toBeNull();
    const clear = await guard({ ...ctx({}), req: { method: "POST", path: "/webhooks/deliveries/clear" } } as any);
    expect(clear?.status).toBe(403);
    expect(seen).toEqual(["read", "clear"]);

    const legacy = createPluginRouteGuard({ authorize: async () => true }, "webhooks");
    expect(await legacy(ctx({}) as any)).toBeNull();
  });
});
