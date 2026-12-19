import type { Context } from "hono";
import { realtimeStreamResponse, DEFAULT_MAX_SUBSCRIBERS } from "../events/stream.js";
import { subscriberCapReached } from "../events/visibility.js";
import { ApiError, errorBody } from "../utils/errors.js";

/**
 * Mounts the resource-scoped Server-Sent Events route. The resource's realtime
 * policy (already composed) supplies the authorized tenant/resource filter;
 * the SSE transport is opened only after that filter exists. A denied or
 * missing policy returns the denial response instead of a stream.
 *
 * Mounting requires a read surface (C5): a resource with neither `list`
 * nor `detail` enabled does not stream — subscribers refetch ids through
 * detail, so without it the stream has no authorized read path. Streams
 * are capped (`realtime.maxSubscribers`, resource config wins over
 * global) and periodically re-authorized.
 */
export function mountRealtimeEvents(
  app: any,
  globalConfig: any,
  config: any,
  realtimeSubscription: (c: Context, options?: { fresh?: boolean }) => Promise<any>,
  methods?: Set<string>
) {
  const isRealtimeEnabled =
    config.realtime !== false &&
    (typeof config.realtime === "object" ? config.realtime.enabled !== false : true) &&
    globalConfig?.realtime !== false &&
    (!methods || methods.has("list") || methods.has("detail"));

  if (isRealtimeEnabled && globalConfig?.eventBus) {
    app.get("/events", async (c: Context) => {
      const filter = await realtimeSubscription(c);
      if (!filter) return c.res;
      const globalRealtime = typeof globalConfig.realtime === "object" ? globalConfig.realtime : {};
      const resourceRealtime = typeof config.realtime === "object" ? config.realtime : {};
      const maxSubscribers =
        resourceRealtime.maxSubscribers ?? globalRealtime.maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
      if (subscriberCapReached(globalConfig.eventBus, maxSubscribers)) {
        const err = new ApiError(503, "TOO_MANY_SUBSCRIBERS", "Event stream subscriber limit reached.");
        return c.json(errorBody(err), 503);
      }
      const keepAliveMs = globalRealtime.keepAliveIntervalMs || 15000;
      return realtimeStreamResponse(
        c,
        (send) => globalConfig.eventBus!.subscribe(filter, send),
        keepAliveMs,
        {
          maxBufferedEvents: resourceRealtime.maxBufferedEvents ?? globalRealtime.maxBufferedEvents,
          reauthIntervalMs: resourceRealtime.reauthIntervalMs ?? globalRealtime.reauthIntervalMs,
          reauthorize: async () => Boolean(await realtimeSubscription(c, { fresh: true })),
        }
      );
    });
  }
}
