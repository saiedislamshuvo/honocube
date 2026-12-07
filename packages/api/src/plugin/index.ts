/** Plugin host and context helpers (contracts/feature mounting lives here). */
export { createPluginApp, type PluginApi } from "./host.js";
export { registerPlugins } from "./register.js";
export { asFeatureContext, type PluginContext } from "./context.js";
