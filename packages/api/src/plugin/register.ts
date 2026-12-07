import type { Feature } from "@honocube/contracts";
import type { PluginApi } from "./host.js";

/**
 * Registers features with a plugin host. Each feature provides its own
 * persistence/authorization, so the kernel never touches its state directly.
 * Registration is synchronous and returns nothing unless the host is
 * configured to mount routes (it's explicit opt-in via `defineApi(features)`).
 */
export function registerPlugins(features: Feature[], host: PluginApi): void {
  for (const feature of features) {
    feature.register(host);
  }
}
