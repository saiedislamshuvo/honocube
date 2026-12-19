import type { Context } from "hono";

export interface RealtimeStreamOptions {
  /** Max events buffered for a slow consumer before the stream is dropped. */
  maxBufferedEvents?: number;
  /** How often to re-run subscriber authorization; 0 disables. */
  reauthIntervalMs?: number;
  /** Returns false (or throws) when the subscriber is no longer authorized. */
  reauthorize?: () => Promise<boolean>;
}

/**
 * Serialise-once frame cache: one event object fanned out to N streams
 * is JSON-encoded once, not N times. WeakMap-keyed, so frames die with
 * the event. Events are immutable once published (ids-only payloads);
 * mutating an event after first delivery would serve the cached frame.
 */
const frameCache = new WeakMap<object, string>();

export function eventFrame(event: any): string {
  if (event !== null && (typeof event === "object" || typeof event === "function")) {
    let frame = frameCache.get(event);
    if (frame === undefined) {
      frame = `data: ${JSON.stringify(event)}\n\n`;
      frameCache.set(event, frame);
    }
    return frame;
  }
  return `data: ${JSON.stringify(event)}\n\n`;
}

export const DEFAULT_MAX_BUFFERED_EVENTS = 100;
export const DEFAULT_MAX_SUBSCRIBERS = 1000;
export const DEFAULT_REAUTH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Opens a server-sent event stream. `subscribed` wires the transport to the
 * event source and returns an unsubscribe function. The stream sends an
 * initial connect comment, then one `data:` frame per event, with periodic
 * keep-alive pings.
 *
 * Backpressure (C5): events queue in a bounded buffer drained by the
 * stream's pull; a consumer that falls more than `maxBufferedEvents`
 * behind is dropped (stream closed, unsubscribed) instead of buffering
 * unboundedly. When `reauthorize` is supplied it re-runs every
 * `reauthIntervalMs`; failure closes the stream so role/tenant revocation
 * takes effect on live connections.
 */
export const realtimeStreamResponse = (
  c: Context,
  subscribed: (send: (event: any) => void) => () => void,
  keepAliveMs = 15000,
  options: RealtimeStreamOptions = {}
): Response => {
  const maxBuffered = options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS;
  const encoder = new TextEncoder();
  const queue: string[] = [];
  let controllerRef: ReadableStreamDefaultController | undefined;
  let closed = false;
  let unsubscribe: () => void = () => {};
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let reauthTimer: ReturnType<typeof setInterval> | undefined;

  const cleanup = () => {
    if (pingTimer) clearInterval(pingTimer);
    if (reauthTimer) clearInterval(reauthTimer);
    unsubscribe();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    cleanup();
    try { controllerRef?.close(); } catch { /* stream already closed */ }
  };

  const drain = () => {
    if (!controllerRef || closed) return;
    while (queue.length > 0 && (controllerRef.desiredSize ?? 1) > 0) {
      try {
        controllerRef.enqueue(encoder.encode(queue.shift()!));
      } catch {
        close();
        return;
      }
    }
  };

  const send = (data: string) => {
    if (closed) return;
    if (queue.length >= maxBuffered) {
      // Slow consumer: drop the stream rather than grow memory.
      close();
      return;
    }
    queue.push(data);
    drain();
  };

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
      unsubscribe = subscribed((event) => send(eventFrame(event)));
      send(": connected\n\n");
      pingTimer = setInterval(() => send(": ping\n\n"), keepAliveMs);
      (pingTimer as any)?.unref?.();
      const reauthMs = options.reauthIntervalMs ?? DEFAULT_REAUTH_INTERVAL_MS;
      if (options.reauthorize && reauthMs > 0) {
        reauthTimer = setInterval(() => {
          Promise.resolve()
            .then(() => options.reauthorize!())
            .then((ok) => { if (!ok) close(); })
            .catch(() => close());
        }, reauthMs);
        (reauthTimer as any)?.unref?.();
      }
      c.req.raw.signal.addEventListener("abort", close, { once: true });
    },
    pull() {
      drain();
    },
    cancel() {
      if (!closed) {
        closed = true;
        cleanup();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
    },
  });
};
