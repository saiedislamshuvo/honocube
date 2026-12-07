import { Hono } from "hono";

/**
 * The plugin host. The kernel stays closed to feature implementations: an
 * optional package mounts through this host and provides the same request
 * context/middleware that every resource route got. Plugins contribute routes
 * and sinks explicitly (no app mutation).
 */
export interface PluginApi {
  app: Hono<any>;
  eventBus?: any;
  resources: Record<string, any>;
}

/**
 * Creates the guarded plugin application wrapper used by the API builder:
 * an Object.create(api) whose route registration methods first apply the
 * shared global middleware and context setter. Plugins receive a real request
 * context via c.get("appContext").
 */
export function createPluginApp(api: Hono<any>, globalMiddleware: any[], contextSetter: any): Hono<any> {
  const guardedApp: any = Object.create(api);
  for (const method of ["get", "post", "put", "patch", "delete", "all"]) {
    const original = (api as any)[method].bind(api);
    guardedApp[method] = (path: any, ...handlers: any[]) => {
      if (typeof path === "string" && handlers.length > 0) {
        return original(path, ...globalMiddleware, contextSetter, ...handlers);
      }
      return original(path, ...handlers);
    };
  }
  const originalOn = (api as any).on.bind(api);
  guardedApp.on = (method: any, path: any, ...handlers: any[]) => {
    if (handlers.length > 0) {
      return originalOn(method, path, ...globalMiddleware, contextSetter, ...handlers);
    }
    return originalOn(method, path, ...handlers);
  };
  return guardedApp;
}
