import type { AppConfig, ApiOptions, ApiApp, ExtractVersion } from "../types.js";
import { Hono } from "hono";
import { buildApi } from "../http/api-builder.js";

/**
 * Public API entrypoint for resource/composed API registration. Delegates to
 * the http/api-builder with the framework's internal metadata symbols so the
 * built app can lint, document and authorize resources consistently.
 */
export function defineApi<
  Env extends Record<string, unknown> = Record<string, unknown>,
  TResources extends Record<string, Hono<any, any, any>> = Record<string, Hono<any, any, any>>,
  V extends string | ApiOptions | undefined = undefined
>(
  resources: TResources,
  versionOrOptions?: V,
  globalConfig?: AppConfig<Env, any>,
  symbols?: {
    resourceConfig: symbol;
    apiConfig: symbol;
    realtimePolicy: symbol;
  }
): ApiApp<Env, TResources, ExtractVersion<V>> {
  const actualSymbols = symbols ?? {
    resourceConfig: Symbol.for("honocube.resource_config"),
    apiConfig: Symbol.for("honocube.api_config"),
    realtimePolicy: Symbol.for("honocube.realtime_policy"),
  };
  return buildApi(resources, versionOrOptions, globalConfig, actualSymbols);
}
