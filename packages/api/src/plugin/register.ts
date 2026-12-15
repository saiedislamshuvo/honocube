import type { Plugin, PluginContext } from "@honocube/contracts";
import { validatePlugins } from "./validate.js";

/**
 * Validates and registers plugins with a plugin host. Each plugin provides
 * its own persistence/authorization, so the kernel never touches its state
 * directly. Registration is synchronous and explicit opt-in via
 * `createApp({ plugins })` / `defineApi` options.
 */
export function registerPlugins(
  plugins: Plugin[],
  hostFor: (plugin: Plugin) => PluginContext
): Plugin[] {
  const validated = validatePlugins(plugins);
  for (const plugin of validated) {
    plugin.register(hostFor(plugin));
  }
  return validated;
}
