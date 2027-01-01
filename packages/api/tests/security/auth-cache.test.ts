import { describe, it, expect, vi } from "vitest";
import { cacheAuthLoader, createTtlCache } from "../../src/policy/auth-cache.js";

describe("D1 auth query cache helpers", () => {
  it("serves repeat membership loads from cache within the TTL", async () => {
    let now = 0;
    const loader = vi.fn(async (userId: string) => [{ userId, role: "admin" }]);
    const load = cacheAuthLoader(loader, { ttlMs: 30_000, now: () => now });
    await load("u1");
    await load("u1");
    expect(loader).toHaveBeenCalledTimes(1);
    now = 30_001;
    await load("u1");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("de-duplicates concurrent loads for the same user into one query", async () => {
    const loader = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return ["org1"];
    });
    const load = cacheAuthLoader(loader);
    const [a, b] = await Promise.all([load("u1"), load("u1")]);
    expect(a).toEqual(["org1"]);
    expect(b).toEqual(["org1"]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("never caches loader failures", async () => {
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("D1 unavailable"))
      .mockResolvedValueOnce(["org1"]);
    const load = cacheAuthLoader(loader);
    await expect(load("u1")).rejects.toThrow("D1 unavailable");
    await expect(load("u1")).resolves.toEqual(["org1"]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("evicts oldest entries past maxEntries", () => {
    const cache = createTtlCache<number>({ maxEntries: 2 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("c")).toBe(3);
    expect(cache.size).toBe(2);
  });
});
