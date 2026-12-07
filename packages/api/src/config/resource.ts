import type { Context, MiddlewareHandler } from "hono";
import type { DatabaseAdapter } from "../adapters/base.js";
import type { StandardSchemaV1 } from "../types.js";

/**
 * Resource-level configuration. Each consumer domain table gets its own
 * declarative config (schema, validation, policy hooks, tenancy, workflow,
 * relations). `kernel/` reads it and enforces every configured policy through
 * the shared execution pipeline.
 */
export type ResourceConfigShape = <TTable = unknown>(
  name: string,
  table: TTable,
  validator: StandardSchemaV1
) => {
  name: string;
  table: TTable;
  validator: StandardSchemaV1;
};
export type { ResourceConfig as ResourceConfigShapeExport } from "../types.js";
export type ResourceConfig<TTable = unknown, TSelect = unknown, TInsert = unknown, Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any> =
  import("../types.js").ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>;

/** Config passed to createApp for database/logical composition. */
export interface ResourceConfigBase {
  name: string;
  table: unknown;
  queryKey?: string;
  adapter?: DatabaseAdapter | ((c: Context<{ Bindings: Record<string, unknown> }>) => DatabaseAdapter);
  middleware?: MiddlewareHandler<{ Bindings: Record<string, unknown> }>[];
  schema?: Record<string, unknown>;
}
