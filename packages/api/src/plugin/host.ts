import { Hono } from "hono";
import {
  createPluginRouteGuard,
  PLUGIN_GUARDED_APP,
  type Plugin,
  type PluginApp,
} from "@honocube/contracts";

/**
 * The plugin host. The kernel stays closed to plugin implementations: an
 * optional package mounts through this host and receives the same request
 * context/middleware that every resource route got, plus the shared
 * fail-closed plugin route guard built from the plugin's declared
 * authorization. Plugins contribute routes and sinks explicitly.
 */
export function createPluginApp(
  api: Hono<any>,
  globalMiddleware: any[],
  contextSetter: any,
  plugin: Plugin
): PluginApp {
  const guard = createPluginRouteGuard(plugin.authorization, plugin.name);
  const guardMiddleware = async (c: any, next: () => Promise<void>) => {
    const denied = await guard(c);
    if (denied) return denied;
    await next();
  };

  const guardedApp: any = Object.create(api);
  guardedApp[PLUGIN_GUARDED_APP] = true;
  for (const method of ["get", "post", "put", "patch", "delete", "all", "use"]) {
    const original = (api as any)[method].bind(api);
    guardedApp[method] = (path: any, ...handlers: any[]) => {
      if (typeof path === "string" && handlers.length > 0) {
        return original(
          path,
          ...globalMiddleware,
          contextSetter,
          guardMiddleware,
          ...handlers
        );
      }
      return original(path, ...handlers);
    };
  }
  const originalOn = (api as any).on.bind(api);
  guardedApp.on = (method: any, path: any, ...handlers: any[]) => {
    if (handlers.length > 0) {
      return originalOn(
        method,
        path,
        ...globalMiddleware,
        contextSetter,
        guardMiddleware,
        ...handlers
      );
    }
    return originalOn(method, path, ...handlers);
  };
  return guardedApp as PluginApp;
}
