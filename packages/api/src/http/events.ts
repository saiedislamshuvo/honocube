import type { Context } from "hono";
import { realtimeStreamResponse } from "../events/stream.js";

/**
 * Mounts the resource-scoped Server-Sent Events route. The resource's realtime
 * policy (already composed) supplies the authorized tenant/resource filter;
 * the SSE transport is opened only after that filter exists. A denied or
 * missing policy returns the denial response instead of a stream.
 */
export function mountRealtimeEvents(
  app: any,
  globalConfig: any,
  config: any,
  realtimeSubscription: (c: Context) => Promise<any>
) {
  const isRealtimeEnabled =
    config.realtime !== false &&
    (typeof config.realtime === "object" ? config.realtime.enabled !== false : true) &&
    globalConfig?.realtime !== false;

  if (isRealtimeEnabled && globalConfig?.eventBus) {
    app.get("/events", async (c: Context) => {
      const filter = await realtimeSubscription(c);
      if (!filter) return c.res;
      const keepAliveMs =
        (typeof globalConfig.realtime === "object" && globalConfig.realtime.keepAliveIntervalMs) || 15000;
      return realtimeStreamResponse(c, (send) => globalConfig.eventBus!.subscribe(filter, send), keepAliveMs);
    });
  }
}
