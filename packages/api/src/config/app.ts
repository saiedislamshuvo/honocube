import type { Context } from "hono";
import type { DatabaseAdapter, DatabaseStrategy } from "../adapters/base.js";

/**
 * App-level configuration for Honocube resources. Re-exported from `types.ts`
 * so existing imports keep working; the config module is the canonical home.
 */
export type { AppConfig as AppConfigShape } from "../types.js";
export type AppConfig<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any> =
  import("../types.js").AppConfig<Env, AppContext>;

export const CONFIG_DEFAULTS = {
  /** Default database execution strategy (batch if the driver supports it). */
  defaultStrategy: "batch" as DatabaseStrategy,
  /** Default cache store is process-local; a shared one is supplied by infra. */
  defaultWindowMs: 60_000,
  /** Default idempotency retention window (24 hours). */
  defaultIdempotencyTtlMs: 86_400_000,
};

/**
 * Resolves the adapter for a resource or app-level fallback.
 * `adapter` can itself be request-scoped (a Hono context factory).
 */
export type AdapterResolver = <TTable = unknown>(
  adapter: DatabaseAdapter<TTable> | ((c: Context<{ Bindings: Record<string, unknown> }>) => DatabaseAdapter<TTable> | undefined) | undefined,
  c: Context<{ Bindings: Record<string, unknown> }>
) => DatabaseAdapter<TTable>;
