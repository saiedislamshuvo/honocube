import type { Context } from "hono";

/**
 * Opens a server-sent event stream. `subscribed` wires the transport to the
 * event source and returns an unsubscribe function. The stream sends an
 * initial connect comment, then one `data:` frame per event, with periodic
 * keep-alive pings.
 */
export const realtimeStreamResponse = (
  c: Context,
  subscribed: (send: (event: any) => void) => () => void,
  keepAliveMs = 15000
): Response => {
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (data: string) => {
        try {
          controller.enqueue(encoder.encode(data));
        } catch {
          // client disconnected
        }
      };
      const unsubscribe = subscribed((event) => send(`data: ${JSON.stringify(event)}\n\n`));
      send(": connected\n\n");
      const pingTimer = setInterval(() => send(": ping\n\n"), keepAliveMs);
      c.req.raw.signal.addEventListener("abort", () => {
        clearInterval(pingTimer);
        unsubscribe();
        try { controller.close(); } catch { /* stream already closed */ }
      }, { once: true });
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
