import {
  PLUGIN_API_VERSION,
  type Plugin,
} from "@honocube/contracts";

/**
 * Startup validation of the plugin list (epic #384 phase 7). Composition
 * fails loudly — duplicate names, incompatible apiVersion, undeclared
 * seams, colliding route prefixes — instead of mounting a silently broken
 * or ambiguous plugin surface. The same plugin object passed twice (e.g.
 * via both createApp and defineApi) is deduplicated, not an error.
 */
export function validatePlugins(plugins: Plugin[]): Plugin[] {
  const unique = [...new Set(plugins)];
  const byName = new Map<string, Plugin>();
  const prefixes: { prefix: string; plugin: string }[] = [];

  for (const plugin of unique) {
    if (!plugin || typeof plugin !== "object") {
      throw new Error("Invalid plugin: expected an object implementing the Plugin contract.");
    }
    if (!plugin.name || typeof plugin.name !== "string") {
      throw new Error("Invalid plugin: every plugin must declare a non-empty string `name`.");
    }
    if (byName.has(plugin.name)) {
      throw new Error(
        `Duplicate plugin name "${plugin.name}": plugin names must be unique. ` +
          `Remove one of the "${plugin.name}" plugins from createApp/defineApi plugins.`
      );
    }
    byName.set(plugin.name, plugin);

    if (plugin.apiVersion !== PLUGIN_API_VERSION) {
      throw new Error(
        `Plugin "${plugin.name}" declares apiVersion ${String(plugin.apiVersion)}, ` +
          `but this kernel speaks plugin apiVersion ${PLUGIN_API_VERSION}. ` +
          `Upgrade the plugin (or the kernel) so they match.`
      );
    }
    if (typeof plugin.register !== "function") {
      throw new Error(`Plugin "${plugin.name}" does not implement register(ctx).`);
    }

    const caps = plugin.capabilities ?? {};
    const seams: [keyof typeof caps, boolean][] = [
      ["auditSink", typeof plugin.auditSink === "function"],
      [
        "outboxSink",
        typeof plugin.outboxSink === "function" ||
          typeof plugin.afterCommit === "function",
      ],
      ["validateWrite", typeof plugin.validateWrite === "function"],
      ["writeSink", typeof plugin.writeSink === "function"],
    ];
    for (const [seam, implemented] of seams) {
      if (implemented && caps[seam] !== true) {
        throw new Error(
          `Plugin "${plugin.name}" implements ${seam} but does not declare it ` +
            `in capabilities. Declare capabilities: { ${seam}: true } so operators ` +
            `can audit what the plugin hooks into.`
        );
      }
    }

    for (const route of caps.routes ?? []) {
      const prefix = route?.prefix;
      if (!prefix || typeof prefix !== "string" || !prefix.startsWith("/")) {
        throw new Error(
          `Plugin "${plugin.name}" declares an invalid route prefix ` +
            `${JSON.stringify(prefix)}: prefixes must be absolute paths like "/audit-logs".`
        );
      }
      const normalized = prefix.replace(/\/+$/, "") || "/";
      for (const other of prefixes) {
        if (
          normalized === other.prefix ||
          normalized.startsWith(`${other.prefix}/`) ||
          other.prefix.startsWith(`${normalized}/`)
        ) {
          throw new Error(
            `Plugin route prefix collision: "${plugin.name}" declares "${normalized}" ` +
              `which overlaps "${other.prefix}" declared by plugin "${other.plugin}". ` +
              `Each route prefix must be owned by exactly one plugin.`
          );
        }
      }
      prefixes.push({ prefix: normalized, plugin: plugin.name });
    }

    for (const permission of plugin.permissions ?? []) {
      if (!permission || typeof permission !== "string") {
        throw new Error(
          `Plugin "${plugin.name}" declares an invalid permission ${JSON.stringify(permission)}: permissions must be non-empty strings.`
        );
      }
    }
  }

  return unique;
}
