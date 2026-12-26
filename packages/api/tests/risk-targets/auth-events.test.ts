import { describe, it, expect, vi } from "vitest";
import { resolveActor, resolveActorObject } from "../../src/policy/auth-resolver.js";
import { subscriberCapReached } from "../../src/events/visibility.js";
import { createEventPublisher } from "../../src/events/publisher.js";
import { createEventBus } from "../../src/events/event-bus.js";

/**
 * Risk-target coverage: actor resolution precedence (auth port beats
 * heuristic appContext fields; a port that resolves nobody must not
 * invent an actor) and the live realtime visibility path.
 *
 * events/visibility.ts previously also exported matchesTenantFilter /
 * matchesRealtimeFilter / toIdsOnlyEvent — dead duplicates of the
 * event-bus filter and the publisher's ids-only construction, called
 * from nowhere and not part of the public index. Two implementations
 * of a tenant-visibility rule is a divergence risk, so they were
 * removed and the behaviour is asserted here on the live paths
 * (createEventBus + createEventPublisher) instead.
 */
describe("resolveActor", () => {
  const c = { req: {} };

  it("auth port id wins over appContext heuristics", async () => {
    const auth = { resolve: vi.fn(async () => ({ id: "port-user", roles: ["admin"] })) };
    await expect(resolveActor(c, auth, { userId: "ctx-user" })).resolves.toBe("port-user");
    expect(auth.resolve).toHaveBeenCalledWith(c);
  });

  it("falls through to appContext when the port resolves nobody", async () => {
    await expect(resolveActor(c, { resolve: async () => null }, { userId: 7 })).resolves.toBe(7);
    await expect(resolveActor(c, { resolve: async () => ({ id: null }) }, { actorId: "a1" })).resolves.toBe("a1");
    await expect(resolveActor(c, { resolve: async () => ({}) }, { sub: "s1" })).resolves.toBe("s1");
  });

  it("heuristic precedence: userId > user.id > actorId > sub", async () => {
    await expect(resolveActor(c, undefined, { userId: 1, user: { id: 2 }, actorId: 3, sub: 4 })).resolves.toBe(1);
    await expect(resolveActor(c, undefined, { user: { id: 2 }, actorId: 3, sub: 4 })).resolves.toBe(2);
    await expect(resolveActor(c, undefined, { actorId: 3, sub: 4 })).resolves.toBe(3);
    await expect(resolveActor(c, undefined, { sub: 4 })).resolves.toBe(4);
    // null userId does not shadow a real nested id
    await expect(resolveActor(c, undefined, { userId: null, user: { id: 9 } })).resolves.toBe(9);
  });

  it("no port and no usable appContext resolves null, never a guess", async () => {
    await expect(resolveActor(c)).resolves.toBeNull();
    await expect(resolveActor(c, undefined, undefined)).resolves.toBeNull();
    await expect(resolveActor(c, undefined, "not-an-object")).resolves.toBeNull();
    await expect(resolveActor(c, undefined, {})).resolves.toBeNull();
    await expect(resolveActor(c, {}, { userId: "x" })).resolves.toBe("x");
  });

  it("port rejection propagates (fail loud, not anonymous)", async () => {
    const auth = { resolve: async () => { throw new Error("idp down"); } };
    await expect(resolveActor(c, auth, { userId: 1 })).rejects.toThrow("idp down");
  });
});

describe("resolveActorObject", () => {
  const c = { req: {} };

  it("returns the port actor verbatim, including null", async () => {
    const actor = { id: "u1", roles: ["editor"], tenantId: "t1" };
    await expect(resolveActorObject(c, { resolve: async () => actor }, { userId: "other" }))
      .resolves.toBe(actor);
    // Port is authoritative: a null actor is NOT backfilled from appContext.
    await expect(resolveActorObject(c, { resolve: async () => null }, { userId: "other" }))
      .resolves.toBeNull();
    await expect(resolveActorObject(c, { resolve: async () => undefined }, { userId: "other" }))
      .resolves.toBeNull();
  });

  it("normalizes appContext id/roles/tenantId when no port", async () => {
    await expect(resolveActorObject(c, undefined, { userId: 5, roles: ["r"], tenantId: "t9" }))
      .resolves.toEqual({ id: 5, roles: ["r"], tenantId: "t9" });
    await expect(resolveActorObject(c, undefined, { user: { id: "u2" } }))
      .resolves.toEqual({ id: "u2", roles: undefined, tenantId: undefined });
    await expect(resolveActorObject(c, undefined, { sub: "s" }))
      .resolves.toMatchObject({ id: "s" });
  });

  it("no identity anywhere resolves null", async () => {
    await expect(resolveActorObject(c)).resolves.toBeNull();
    await expect(resolveActorObject(c, undefined, {})).resolves.toBeNull();
    await expect(resolveActorObject(c, undefined, { userId: null, actorId: null })).resolves.toBeNull();
    await expect(resolveActorObject(c, undefined, 42)).resolves.toBeNull();
  });
});

describe("subscriberCapReached", () => {
  it("true only when the bus reports a count at/over the cap", () => {
    expect(subscriberCapReached({ subscriberCount: () => 10 }, 10)).toBe(true);
    expect(subscriberCapReached({ subscriberCount: () => 11 }, 10)).toBe(true);
    expect(subscriberCapReached({ subscriberCount: () => 9 }, 10)).toBe(false);
    expect(subscriberCapReached({ subscriberCount: () => 0 }, 10)).toBe(false);
  });

  it("custom buses that cannot report a count are never capped here", () => {
    expect(subscriberCapReached({}, 1)).toBe(false);
    expect(subscriberCapReached(undefined, 1)).toBe(false);
    expect(subscriberCapReached(null, 1)).toBe(false);
    expect(subscriberCapReached({ subscriberCount: 5 }, 1)).toBe(false);
  });
});

describe("event bus tenant/type visibility (live path)", () => {
  const collect = (bus: any, filter: any) => {
    const seen: any[] = [];
    bus.subscribe(filter, (e: any) => seen.push(e));
    return seen;
  };

  it("tenant-scoped subscriber sees only its tenant's events", () => {
    const bus = createEventBus();
    const seen = collect(bus, { resource: "posts", tenantId: "t1" });
    bus.publish({ type: "create", resource: "posts", ids: [1], tenantId: "t1" });
    bus.publish({ type: "create", resource: "posts", ids: [2], tenantId: "t2" });
    bus.publish({ type: "create", resource: "posts", ids: [3], tenantIds: ["t2", "t1"] });
    expect(seen.map((e) => e.ids)).toEqual([[1], [3]]);
  });

  it("tenant-scoped subscriber fails closed: no tenant, bypassed, empty allow-set", () => {
    const bus = createEventBus();
    const scoped = collect(bus, { resource: "posts", tenantFilterRequired: true });
    const emptyAllow = collect(bus, { resource: "posts", tenantFilterRequired: true, tenantIds: [] });
    bus.publish({ type: "create", resource: "posts", ids: [1], tenantId: "t1" });
    bus.publish({ type: "create", resource: "posts", ids: [2] });
    bus.publish({ type: "create", resource: "posts", ids: [3], tenantId: "t1", tenantBypassed: true });
    expect(scoped).toEqual([]);
    expect(emptyAllow).toEqual([]);
  });

  it("unscoped subscriber sees tenantless and bypassed events; type filter restricts kinds", () => {
    const bus = createEventBus();
    const all = collect(bus, { resource: "posts" });
    const creates = collect(bus, { resource: "posts", type: ["create"] });
    const star = collect(bus, { resource: "posts", type: "*" });
    const starInArray = collect(bus, { resource: "posts", type: ["*"] });
    const single = collect(bus, { resource: "posts", type: "delete" });
    bus.publish({ type: "create", resource: "posts", ids: [1] });
    bus.publish({ type: "delete", resource: "posts", ids: [1], tenantBypassed: true });
    bus.publish({ type: "create", resource: "users", ids: [9] });
    expect(all.map((e) => e.type)).toEqual(["create", "delete"]);
    expect(creates.map((e) => e.type)).toEqual(["create"]);
    expect(star).toHaveLength(2);
    expect(starInArray).toHaveLength(2);
    expect(single.map((e) => e.type)).toEqual(["delete"]);
  });

  it("channel-string subscriptions: resource:, tenant:, *, bare name", () => {
    const bus = createEventBus();
    const byResource = collect(bus, "resource:posts");
    const byTenant = collect(bus, "tenant:t1");
    const wildcard = collect(bus, "*");
    const bare = collect(bus, "users");
    bus.publish({ type: "create", resource: "posts", ids: [1], tenantId: "t1" });
    bus.publish({ type: "create", resource: "users", ids: [2], tenantId: "t2" });
    expect(byResource).toHaveLength(1);
    expect(byTenant.map((e) => e.resource)).toEqual(["posts"]);
    expect(wildcard).toHaveLength(2);
    expect(bare.map((e) => e.resource)).toEqual(["users"]);
  });

  it("empty resource array matches nothing; unsubscribe stops delivery and count", () => {
    const bus = createEventBus();
    const none = collect(bus, { resource: [] });
    const seen: any[] = [];
    const off = bus.subscribe({ resource: "posts" }, (e: any) => seen.push(e));
    expect(bus.subscriberCount()).toBe(2);
    bus.publish({ type: "create", resource: "posts", ids: [1] });
    off();
    off(); // idempotent
    bus.publish({ type: "create", resource: "posts", ids: [2] });
    expect(none).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(bus.subscriberCount()).toBe(1);
  });

  it("a throwing subscriber does not starve later subscribers", () => {
    const bus = createEventBus();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: any[] = [];
    bus.subscribe({ resource: "posts" }, () => { throw new Error("boom"); });
    bus.subscribe({ resource: "posts" }, (e: any) => seen.push(e));
    bus.publish({ type: "create", resource: "posts", ids: [1] });
    expect(seen).toHaveLength(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("delivery order is subscription order across resource and wildcard buckets", () => {
    const bus = createEventBus();
    const order: string[] = [];
    bus.subscribe({ resource: "*" }, () => order.push("wild-1"));
    bus.subscribe({ resource: "posts" }, () => order.push("posts"));
    bus.subscribe({}, () => order.push("wild-2"));
    bus.publish({ type: "create", resource: "posts", ids: [1] });
    expect(order).toEqual(["wild-1", "posts", "wild-2"]);
  });
});

describe("event publisher ids-only shape (live path)", () => {
  it("bus event carries ids + tenant routing, never the record body", async () => {
    const published: any[] = [];
    const { emitEvent } = createEventPublisher(
      { eventBus: { publish: (e: any) => published.push(e) } },
      { name: "posts" }
    );
    await emitEvent({ userId: 1 }, "create", { id: 42, title: "secret draft", tenantId: "t1" }, undefined, {
      isTenancyActive: true, isBypassed: false, tenantVal: "t1",
    } as any);
    expect(published).toEqual([{
      type: "create", resource: "posts", ids: [42],
      tenantIds: ["t1"], tenantId: "t1", tenantBypassed: false,
    }]);
    expect(JSON.stringify(published)).not.toContain("secret draft");
  });

  it("multi-tenant write stamps tenantIds without a singular tenantId; bypass stamps no tenants", async () => {
    const published: any[] = [];
    const { emitEvent } = createEventPublisher(
      { eventBus: { publish: (e: any) => published.push(e) } },
      { name: "posts" }
    );
    await emitEvent({}, "update", undefined, [1, 2], {
      isTenancyActive: true, isBypassed: false, tenantVal: ["t1", "t2"],
    } as any);
    await emitEvent({}, "delete", { id: 3 }, undefined, {
      isTenancyActive: true, isBypassed: true, tenantVal: "t1",
    } as any);
    await emitEvent({}, "create", { title: "no id" }, undefined, undefined);
    expect(published[0]).toEqual({
      type: "update", resource: "posts", ids: [1, 2],
      tenantIds: ["t1", "t2"], tenantBypassed: false,
    });
    expect(published[1]).toEqual({
      type: "delete", resource: "posts", ids: [3], tenantBypassed: true,
    });
    expect(published[2]).toEqual({ type: "create", resource: "posts", ids: undefined });
  });

  it("onEvent (trusted server callback) still receives the raw record; no bus is fine", async () => {
    const events: any[] = [];
    const { emitEvent } = createEventPublisher(
      { onEvent: async (e: any) => events.push(e) },
      { name: "posts" }
    );
    await emitEvent({ userId: 1 }, "create", { id: 1, title: "x" }, [1]);
    expect(events).toEqual([{
      type: "create", resource: "posts", data: { id: 1, title: "x" },
      ids: [1], appContext: { userId: 1 },
    }]);
    const bare = createEventPublisher({}, { name: "posts" });
    await expect(bare.emitEvent({}, "create", { id: 1 })).resolves.toBeUndefined();
  });
});
