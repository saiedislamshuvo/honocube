import type { FeatureContext } from "@honocube/contracts";
import type { PluginApi } from "./host.js";

/** The context supplied to a plugin on registration. */
export type PluginContext = PluginApi;

/**
 * Frames the `Feature.register` call as the plugin mount: a host supplies a
 * guarded application surface (guaranteed global middleware/context), and the
 * feature receives it as `FeatureContext`.
 */
export function asFeatureContext(host: PluginContext): FeatureContext {
  return host as any as FeatureContext;
}
