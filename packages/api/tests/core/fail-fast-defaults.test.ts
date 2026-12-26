import { describe, it, expect, beforeEach, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
import {
  createMemoryRateLimitStore,
  createMemoryIdempotencyStorage,
  createEventBus,
  resetMemoryStoreWarnings,
  isMemoryStore,
} from "../../src/index.js";
import { createAutomationPlugin } from "../../../automation/src/plugin.js";
import { createMetadataPlugin } from "../../../metadata/src/plugin.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../../../metadata/src/store.js";
import { createEmailPlugin } from "../../../email/src/plugin.js";
import { createMemoryEmailTemplateStore } from "../../../email/src/store.js";
import { createMediaPlugin } from "../../../media/src/plugin.js";
import { createNotificationsPlugin } from "../../../notifications/src/plugin.js";
import { createWebhookPlugin } from "../../../webhooks/src/plugin.js";
import { createCurrencyPlugin } from "../../../currency/src/plugin.js";
import { createDomainsPlugin } from "../../../domains/src/plugin.js";
import { createAuditPlugin } from "../../../audit/src/plugin.js";
import { createMemoryAuditLogStore } from "../../../audit/src/store.js";

// P0.6 fail-fast defaults: undeclared runtime is warn-only (once per
// concern, stable code); declared workers/node-multi refuses implicit
// in-memory defaults at startup; explicit memory stores are allowed
// with a warning; state.memoryStores is the explicit opt-out.
const fakeAdapter: any = {};
const captureLogger = () => {
  const warns: string[] = [];
  return {
    warns,
    logger: {
      info: () => {},
      warn: (m: string) => warns.push(m),
      error: () => {},
      debug: () => {},
    },
  };
};

beforeEach(() => {
  resetMemoryStoreWarnings();
});

describe("fail-fast defaults (P0.6)", () => {
  it("undeclared runtime warns once per concern with a stable code, never throws", () => {
    const { warns, logger } = captureLogger();
    createApp({ adapter: fakeAdapter, logger, rateLimit: { limit: 10, window: "1m" } } as any);
    createApp({ adapter: fakeAdapter, logger, rateLimit: { limit: 10, window: "1m" } } as any);
    const rateWarns = warns.filter((w) => w.includes("HONOCUBE_MEMORY_STORE_RATE_LIMIT"));
    expect(rateWarns).toHaveLength(1);
    expect(rateWarns[0]).toMatch(/runtime/);
    expect(rateWarns[0]).toMatch(/memoryStores: "allow"/);
  });

  it("declared node-single is silent for implicit memory defaults", () => {
    const { warns, logger } = captureLogger();
    createApp({
      adapter: fakeAdapter, logger, runtime: "node-single",
      rateLimit: { limit: 10, window: "1m" },
      idempotency: { enabled: true },
      realtime: true,
    } as any);
    expect(warns).toEqual([]);
  });

  it("declared workers refuses implicit rate-limit, idempotency and event-bus defaults", () => {
    expect(() =>
      createApp({ adapter: fakeAdapter, runtime: "workers", rateLimit: { limit: 1 } } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_RATE_LIMIT.*memoryStores: "allow"/s);
    expect(() =>
      createApp({ adapter: fakeAdapter, runtime: "node-multi", idempotency: { enabled: true } } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_IDEMPOTENCY/);
    expect(() =>
      createApp({ adapter: fakeAdapter, runtime: "workers", realtime: true } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_EVENT_BUS/);
  });

  it("explicitly passed memory stores are allowed under workers, with a warning", () => {
    const { warns, logger } = captureLogger();
    const app = createApp({
      adapter: fakeAdapter, logger, runtime: "workers",
      rateLimit: { limit: 10, store: createMemoryRateLimitStore() },
      idempotency: { enabled: true, storage: createMemoryIdempotencyStorage() },
      realtime: true,
      eventBus: createEventBus(),
    } as any);
    expect(app.eventBus).toBeTruthy();
    expect(warns.join("\n")).toMatch(/HONOCUBE_MEMORY_STORE_RATE_LIMIT/);
    expect(warns.join("\n")).toMatch(/HONOCUBE_MEMORY_STORE_IDEMPOTENCY/);
    expect(warns.join("\n")).toMatch(/HONOCUBE_MEMORY_STORE_EVENT_BUS/);
    expect(isMemoryStore(createMemoryRateLimitStore())).toBe(true);
  });

  it("state.memoryStores allow/warn/throw govern the policy", () => {
    const { warns, logger } = captureLogger();
    // allow: explicit opt-out, silent even under workers
    createApp({
      adapter: fakeAdapter, logger, runtime: "workers",
      state: { memoryStores: "allow" },
      rateLimit: { limit: 1 }, realtime: true,
    } as any);
    expect(warns).toEqual([]);
    // warn: downgrades the workers throw to a warning
    createApp({
      adapter: fakeAdapter, logger, runtime: "workers",
      state: { memoryStores: "warn" },
      rateLimit: { limit: 1 },
    } as any);
    expect(warns.join("\n")).toMatch(/HONOCUBE_MEMORY_STORE_RATE_LIMIT/);
    // throw: refuses even explicit memory on node-single
    expect(() =>
      createApp({
        adapter: fakeAdapter, runtime: "node-single",
        state: { memoryStores: "throw" },
        rateLimit: { limit: 1, store: createMemoryRateLimitStore() },
      } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_RATE_LIMIT/);
  });

  it("invalid runtime declaration fails fast instead of behaving as undeclared", () => {
    expect(() =>
      createApp({ adapter: fakeAdapter, runtime: "edge" } as any)
    ).toThrow(/Invalid runtime/);
  });

  it("strategy none warns undeclared, throws under workers unless explicitly allowed", () => {
    const { warns, logger } = captureLogger();
    createApp({ adapter: fakeAdapter, logger, strategy: "none" } as any);
    expect(warns.join("\n")).toMatch(/HONOCUBE_STRATEGY_NONE/);
    expect(() =>
      createApp({ adapter: fakeAdapter, runtime: "workers", strategy: "none" } as any)
    ).toThrow(/HONOCUBE_STRATEGY_NONE.*memoryStores: "allow"/s);
    // A "warn" policy does not authorise non-atomic writes on workers.
    expect(() =>
      createApp({
        adapter: fakeAdapter, runtime: "workers", strategy: "none",
        state: { memoryStores: "warn" },
      } as any)
    ).toThrow(/HONOCUBE_STRATEGY_NONE/);
    createApp({
      adapter: fakeAdapter, runtime: "workers", strategy: "none",
      state: { memoryStores: "allow" },
    } as any);
  });

  it("unused idempotency default does not fail a workers app; enabling it on a resource does", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, runtime: "workers" } as any);
    // No idempotency anywhere: defines fine.
    app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      methods: ["create"],
    } as any);
    // Resource opts in without storage: implicit memory default refuses.
    expect(() =>
      app.defineResource({
        public: true, name: "posts2", table: posts,
        validator: z.object({ title: z.string() }),
        methods: ["create"],
        idempotency: { enabled: true },
      } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_IDEMPOTENCY/);
  });

  it("per-resource rate limit without a store refuses under workers; inheriting a shared store passes", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, runtime: "workers" } as any);
    expect(() =>
      app.defineResource({
        public: true, name: "posts", table: posts,
        validator: z.object({ title: z.string() }),
        methods: ["create"],
        rateLimit: { limit: 5, window: "1m" },
      } as any)
    ).toThrow(/HONOCUBE_MEMORY_STORE_RATE_LIMIT/);

    const sharedStore = {
      increment: async () => ({ allowed: true, limit: 5, remaining: 4, reset: 60 }),
    };
    const app2 = createApp({
      adapter, runtime: "workers",
      rateLimit: { limit: 5, window: "1m", store: sharedStore },
    } as any);
    // Resource config without a store inherits the app-level shared store.
    app2.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      methods: ["create"],
      rateLimit: { limit: 5, window: "1m" },
    } as any);
  });

  it("plugin factories refuse implicit memory stores under a declared workers runtime", () => {
    // Automation stores are explicit/required (Phase 3).
    expect(() => createAutomationPlugin({ runtime: "workers" } as any))
      .toThrow(/ruleStore and runStore are required/);
    // Metadata stores are explicit/required (definitions + per-resource values).
    expect(() => createMetadataPlugin({ runtime: "workers" } as any))
      .toThrow(/definitions store is required/);
    // Email store is explicit/required (Phase 3).
    expect(() => createEmailPlugin({ runtime: "workers" } as any))
      .toThrow(/store is required/);
    // Media store is explicit/required (Phase 3).
    expect(() => createMediaPlugin({ runtime: "node-multi" } as any))
      .toThrow(/store is required/);
    // Notifications stores are explicit/required (Phase 3).
    expect(() => createNotificationsPlugin({ runtime: "workers" } as any))
      .toThrow(/store and ruleStore are required/);
    // Webhooks stores are explicit/required (Phase 2): no implicit
    // memory default exists to refuse under workers.
    expect(() => createWebhookPlugin({ runtime: "workers" } as any))
      .toThrow(/endpointStore is required/);
    // Currency manager/stores are explicit/required (Phase 3).
    expect(() => createCurrencyPlugin({ scope: "global", runtime: "workers" } as any))
      .toThrow(/manager, or both store and rateStore, is required/);
    // Domains store/manager is explicit/required (Phase 3).
    expect(() => createDomainsPlugin({ runtime: "workers" } as any))
      .toThrow(/store or manager is required/);
  });

  it("explicit plugin memory store is allowed under workers with a warning; audit precedent holds", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      createMetadataPlugin({
        runtime: "workers",
        definitions: createMemoryMetadataDefinitionStore(),
        values: { posts: createMemoryMetadataValueStore("posts") },
      } as any);
      // Audit requires an explicit store; memory is explicit, so warn-only.
      createAuditPlugin({
        runtime: "workers",
        store: createMemoryAuditLogStore(),
        public: true,
      } as any);
      const text = warn.mock.calls.flat().join("\n");
      expect(text).toMatch(/HONOCUBE_MEMORY_STORE_METADATA_DEFINITIONS/);
      expect(text).toMatch(/HONOCUBE_MEMORY_STORE_AUDIT_STORE/);
    } finally {
      warn.mockRestore();
    }
  });

  it("app-level runtime threads through PluginContext to plugin registration", () => {
    // Email store is explicit/required (Phase 3): an explicitly passed
    // memory store under workers is allowed with a warning at
    // registration (the implicit default that used to throw is gone).
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const workersApp = createApp({ adapter: fakeAdapter, runtime: "workers" } as any);
      workersApp.defineApi({}, { plugins: [createEmailPlugin({ public: true, store: createMemoryEmailTemplateStore() })] } as any);
      expect(warn.mock.calls.flat().join("\n")).toMatch(/HONOCUBE_MEMORY_STORE_EMAIL_STORE/);
    } finally {
      warn.mockRestore();
    }

    const { warns, logger } = captureLogger();
    const singleApp = createApp({
      adapter: fakeAdapter, logger, runtime: "node-single",
    } as any);
    singleApp.defineApi({}, { plugins: [createEmailPlugin({ public: true, store: createMemoryEmailTemplateStore() })] } as any);
    expect(warns).toEqual([]);
  });
});
