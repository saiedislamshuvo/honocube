import { Hono } from "hono";
import type { AppConfig, ApiOptions, ApiApp, ExtractVersion, InferSelect, InferInsert, ResourceConfig, ResourceApp } from "../types.js";
import { createApp as createAppImpl } from "../interface/create-app.js";
import { defineApi as defineApiImpl } from "../interface/define-api.js";
import { defineResourceRouter } from "../kernel/resource.js";

/**
 * The kernel's public entrypoint. `core/factory.ts` now keeps only the public
 * names and forwards the composition to the interface and kernel modules.
 * `RESOURCE_CONFIG`/`API_CONFIG` are public metadata symbols used for
 * introspection and boundary tests.
 */
export const RESOURCE_CONFIG = Symbol.for("honocube.resource_config");
export const API_CONFIG = Symbol.for("honocube.api_config");
/** Internal realtime authorization policy symbol attached to resource apps. */
export const REALTIME_POLICY = Symbol.for("honocube.realtime_policy");

/** Creates the resource framework with global configuration. */
export function createApp<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any>(
  globalConfig: AppConfig<Env, AppContext>
) {
  return createAppImpl(globalConfig, {
    resourceConfig: RESOURCE_CONFIG,
    apiConfig: API_CONFIG,
    realtimePolicy: REALTIME_POLICY,
  });
}

/** Defines a resource router via the shared assembly. */
export function defineResource<
  TTable,
  TSelect = InferSelect<TTable>,
  TInsert = InferInsert<TTable>,
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
>(
  config: ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>,
  globalConfig?: AppConfig<Env, AppContext>
): ResourceApp<Env, TSelect, TInsert> {
  if (!globalConfig) {
    throw new Error("defineResource requires a global config (use createApp().defineResource or pass config).");
  }
  return defineResourceRouter<TTable, TSelect, TInsert, Env, AppContext>(config, globalConfig, {
    resourceConfig: RESOURCE_CONFIG,
    realtimePolicy: REALTIME_POLICY,
  });
}

/** Composes the API from resource sub-apps via the api-builder. */
export function defineApi<
  Env extends Record<string, unknown> = Record<string, unknown>,
  TResources extends Record<string, Hono<any, any, any>> = Record<string, Hono<any, any, any>>,
  V extends string | ApiOptions | undefined = undefined
>(
  resources: TResources,
  versionOrOptions?: V,
  globalConfig?: AppConfig<Env, any>
): ApiApp<Env, TResources, ExtractVersion<V>> {
  return defineApiImpl(resources, versionOrOptions, globalConfig, {
    resourceConfig: RESOURCE_CONFIG,
    apiConfig: API_CONFIG,
    realtimePolicy: REALTIME_POLICY,
  });
}
