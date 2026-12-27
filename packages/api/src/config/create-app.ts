import { Hono } from "hono";
import {
  assertNonAtomicStrategy,
  assertRuntimeConfig,
  assertStoreChoice,
  tagMemoryStore,
} from "@honocube/contracts";
import { AppConfig, ApiOptions, ApiApp, ExtractVersion, InferSelect, InferInsert, ResourceConfig } from "../types.js";
import { createEventBus } from "../events/event-bus.js";
import { buildApi } from "../http/api-builder.js";
import { defineResourceRouter } from "../kernel/resource.js";
import { createMemoryRateLimitStore } from "../infra/rate-limit.js";
import { createMemoryIdempotencyStorage } from "../infra/idempotency.js";
import { DEFAULT_STRATEGY as DEFAULT_STRATEGY_IMPL } from "../data/execution.js";
import { validatePlugins } from "../plugin/validate.js";

/**
 * Creates the resource framework with global configuration. Defaults for log
 * level, idempotency storage, rate-limit store and execution strategy are
 * applied on a copy of the caller's config, never on the caller's object.
 * Resource and API composition is delegated to the kernel and http modules.
 *
 * Fail-fast defaults (P0.6): the declared `runtime`/`state` policy is
 * applied to every implicit in-memory default created here (rate-limit
 * store, idempotency storage, event bus) and to `strategy: "none"`.
 * Undeclared runtime warns once per concern; declared workers/node-multi
 * throws for implicit defaults; explicitly passed memory stores are
 * allowed with a warning. See contracts `memory-store.ts`.
 */
export function createApp<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any>(
  globalConfig: AppConfig<Env, AppContext>,
  symbols: {
    resourceConfig: symbol;
    apiConfig: symbol;
    realtimePolicy: symbol;
    recordAuthorizer: symbol;
    importService: symbol;
  }
) {
  // Copy the config so the caller's object is never mutated. The defaults are
  // applied to the copy, not written back into the object the caller holds.
  const appConfig: AppConfig<Env, AppContext> = { ...globalConfig };
  if (appConfig.plugins) appConfig.plugins = validatePlugins(appConfig.plugins);

  // Setup default logger if none provided (first, so fail-fast warnings
  // below go through the app logger).
  if (!appConfig.logger) {
    appConfig.logger = {
      info: (msg, ...meta) => console.log(`[HonoCube INFO] ${msg}`, ...meta),
      warn: (msg, ...meta) => console.warn(`[HonoCube WARN] ${msg}`, ...meta),
      error: (msg, err, ...meta) => console.error(`[HonoCube ERROR] ${msg}`, err, ...meta),
      debug: (msg, ...meta) => console.debug(`[HonoCube DEBUG] ${msg}`, ...meta),
    };
  }
  const warn = (message: string) => appConfig.logger!.warn(message);
  const runtimeState = { runtime: appConfig.runtime, state: appConfig.state, warn };

  assertRuntimeConfig(appConfig.runtime, appConfig.state);

  if (appConfig.strategy === "none") {
    assertNonAtomicStrategy(runtimeState);
  }

  // Rate limiting: an explicit store/rateLimiter is the operator's
  // choice (memory-tagged ones warn); with neither, the implicit
  // memory default is subject to the runtime policy.
  if (appConfig.rateLimiter) {
    assertStoreChoice({ concern: "rate-limit", store: appConfig.rateLimiter, ...runtimeState });
  }
  if (appConfig.rateLimit) {
    if (appConfig.rateLimit.store) {
      assertStoreChoice({ concern: "rate-limit", store: appConfig.rateLimit.store, ...runtimeState });
    } else if (!appConfig.rateLimiter) {
      assertStoreChoice({
        concern: "rate-limit",
        source: "implicit",
        guidance: "Pass rateLimit.store (e.g. a Redis/Upstash store) for shared limits.",
        ...runtimeState,
      });
      appConfig.rateLimit = {
        ...appConfig.rateLimit,
        store: tagMemoryStore(createMemoryRateLimitStore(), "rate-limit", "implicit"),
      };
    }
  }

  // One shared app-level idempotency storage (P0.2): resources that
  // enable idempotency without their own storage share this key space
  // instead of each silently getting a private memory map. Enabling is
  // still opt-in per app/resource; this only supplies the storage.
  // P0.6: the implicit memory default is only asserted here when
  // idempotency is actually configured at app level — an app that
  // never enables it must not fail startup for an unused default.
  // A resource that enables it later asserts at defineResource time
  // (the storage is tagged "implicit" so the source is not lost).
  if (appConfig.idempotency?.storage) {
    if (appConfig.idempotency.enabled !== false) {
      assertStoreChoice({ concern: "idempotency", store: appConfig.idempotency.storage, ...runtimeState });
    }
  } else {
    if (appConfig.idempotency && appConfig.idempotency.enabled !== false) {
      assertStoreChoice({
        concern: "idempotency",
        source: "implicit",
        guidance:
          "Pass idempotency.storage implementing claim/complete/release over a " +
          "shared store — e.g. createSqliteIdempotencyStorage(adapter) over the " +
          "honocube_idempotency table (README \"Idempotency storage\").",
        ...runtimeState,
      });
    }
    const storage = tagMemoryStore(createMemoryIdempotencyStorage(), "idempotency", "implicit");
    if (appConfig.idempotency) {
      appConfig.idempotency = { ...appConfig.idempotency, storage };
    } else {
      // Do NOT materialise an idempotency config the operator never
      // wrote: resource enabling keys off config presence, so an
      // injected `{ storage }` silently enabled idempotency (and now
      // its fail-fast assertion) on every resource. The shared
      // default travels on an internal field instead and is only
      // used by resources that opt in.
      (appConfig as any)._defaultIdempotencyStorage = storage;
    }
  }

  // Set default strategy to batch if not provided
  if (!appConfig.strategy) {
    appConfig.strategy = DEFAULT_STRATEGY_IMPL;
  }

  // HTTP SSE is opt-in. A consumer-supplied bus remains an explicit opt-in.
  const realtimeEnabled = appConfig.realtime === true ||
    (typeof appConfig.realtime === "object" && appConfig.realtime.enabled === true);
  if (appConfig.eventBus) {
    assertStoreChoice({
      concern: "event-bus",
      store: appConfig.eventBus,
      guidance: "Pass a shared event bus (e.g. Durable Objects / Redis pub-sub) for cross-isolate delivery.",
      ...runtimeState,
    });
  } else if (realtimeEnabled) {
    assertStoreChoice({
      concern: "event-bus",
      source: "implicit",
      guidance: "Pass eventBus with a shared transport for cross-isolate delivery.",
      ...runtimeState,
    });
    appConfig.eventBus = tagMemoryStore(createEventBus(), "event-bus", "implicit");
  }

  return {
    eventBus: appConfig.eventBus!,

    defineResource: <
      TTable,
      TSelect = InferSelect<TTable>,
      TInsert = InferInsert<TTable>
    >(
      config: ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>
    ) => defineResourceRouter<TTable, TSelect, TInsert, Env, AppContext>(config, appConfig, symbols),

    defineApi: <
      TResources extends Record<string, Hono<any, any, any>>,
      V extends string | ApiOptions | undefined = undefined
    >(
      resources: TResources,
      versionOrOptions?: V
    ) => {
      let finalOpts = versionOrOptions;
      if (typeof versionOrOptions === "object" && versionOrOptions !== null) {
        finalOpts = { ...(versionOrOptions as any) };
        if (!(finalOpts as any).eventBus && appConfig.eventBus) {
          (finalOpts as any).eventBus = appConfig.eventBus;
        }
        if (!(finalOpts as any).plugins && appConfig.plugins) {
          (finalOpts as any).plugins = appConfig.plugins;
        }
        if (!(finalOpts as any).runtime && appConfig.runtime) {
          (finalOpts as any).runtime = appConfig.runtime;
        }
        if (!(finalOpts as any).state && appConfig.state) {
          (finalOpts as any).state = appConfig.state;
        }
      } else if (!versionOrOptions) {
        finalOpts = {
          eventBus: appConfig.eventBus,
          plugins: appConfig.plugins,
          runtime: appConfig.runtime,
          state: appConfig.state,
        } as any as V;
      }
      return buildApi(resources, finalOpts, appConfig, symbols) as ApiApp<Env, TResources, ExtractVersion<V>>;
    }
  };
}
