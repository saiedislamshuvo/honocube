import { Hono } from "hono";
import { AppConfig, ApiOptions, ApiApp, ExtractVersion, InferSelect, InferInsert, ResourceConfig } from "../types.js";
import { createEventBus } from "../realtime/event-bus.js";
import { buildApi } from "../http/api-builder.js";
import { defineResourceRouter } from "../kernel/resource.js";
import { createMemoryRateLimitStore } from "../utils/rate-limit.js";
import { createMemoryIdempotencyStorage } from "../utils/idempotency.js";
import { DEFAULT_STRATEGY as DEFAULT_STRATEGY_IMPL } from "../data/execution.js";
import { validatePlugins } from "../plugin/validate.js";

/**
 * Creates the resource framework with global configuration. Defaults for log
 * level, idempotency storage, rate-limit store and execution strategy are
 * applied on a copy of the caller's config, never on the caller's object.
 * Resource and API composition is delegated to the kernel and http modules.
 */
export function createApp<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any>(
  globalConfig: AppConfig<Env, AppContext>,
  symbols: {
    resourceConfig: symbol;
    apiConfig: symbol;
    realtimePolicy: symbol;
  }
) {
  // Copy the config so the caller's object is never mutated. The defaults are
  // applied to the copy, not written back into the object the caller holds.
  const appConfig: AppConfig<Env, AppContext> = { ...globalConfig };
  if (appConfig.plugins) appConfig.plugins = validatePlugins(appConfig.plugins);

  if (appConfig.rateLimit && !appConfig.rateLimit.store) {
    appConfig.rateLimit = {
      ...appConfig.rateLimit,
      store: createMemoryRateLimitStore(),
    };
  }

  // One shared app-level idempotency storage (P0.2): resources that
  // enable idempotency without their own storage share this key space
  // instead of each silently getting a private memory map. Enabling is
  // still opt-in per app/resource; this only supplies the storage.
  if (!appConfig.idempotency?.storage) {
    appConfig.idempotency = {
      ...appConfig.idempotency,
      storage: createMemoryIdempotencyStorage(),
    };
  }

  // Set default strategy to batch if not provided
  if (!appConfig.strategy) {
    appConfig.strategy = DEFAULT_STRATEGY_IMPL;
  }

  // Setup default logger if none provided
  if (!appConfig.logger) {
    appConfig.logger = {
      info: (msg, ...meta) => console.log(`[HonoCube INFO] ${msg}`, ...meta),
      warn: (msg, ...meta) => console.warn(`[HonoCube WARN] ${msg}`, ...meta),
      error: (msg, err, ...meta) => console.error(`[HonoCube ERROR] ${msg}`, err, ...meta),
      debug: (msg, ...meta) => console.debug(`[HonoCube DEBUG] ${msg}`, ...meta),
    };
  }

  // HTTP SSE is opt-in. A consumer-supplied bus remains an explicit opt-in.
  if (appConfig.realtime === true ||
      (typeof appConfig.realtime === "object" && appConfig.realtime.enabled === true)) {
    appConfig.eventBus ??= createEventBus();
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
      } else if (!versionOrOptions) {
        finalOpts = {
          eventBus: appConfig.eventBus,
          plugins: appConfig.plugins,
        } as any as V;
      }
      return buildApi(resources, finalOpts, appConfig, symbols) as ApiApp<Env, TResources, ExtractVersion<V>>;
    }
  };
}
