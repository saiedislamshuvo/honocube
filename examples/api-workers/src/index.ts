import { drizzle } from "drizzle-orm/d1";
import {
  createDrizzleAdapter,
  createSqliteIdempotencyStorage,
} from "@honocube/api";
import { createApi } from "./app.js";
import type { Env } from "./app.js";

/**
 * Workers entrypoint. Bindings (env.DB, env.API_KEY) only exist per
 * request, so the app is built lazily on first fetch and cached for
 * the isolate's lifetime; the adapter itself is a per-request
 * factory `(c) => …` reading `c.env.DB`.
 *
 * `driver: "d1"` is explicit on purpose: driver detection reads
 * constructor names, which Workers bundling/minification destroys.
 * Without it the adapter goes conservative and CAS writes refuse.
 */
let cached: ReturnType<typeof createApi> | undefined;

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    cached ??= createApi({
      adapter: (c) =>
        createDrizzleAdapter(drizzle(c.env.DB as never), {
          dialect: "sqlite",
          driver: "d1",
        }),
      getApiKey: (c) => c.env.API_KEY,
      // Shipped shared store over the same D1 database: two isolates
      // cannot both execute one Idempotency-Key. The getter defers
      // binding access to first use. Requires the
      // honocube_idempotency table (migration 0001).
      idempotencyStorage: createSqliteIdempotencyStorage(() => env.DB),
    });
    return Promise.resolve(cached.fetch(request, env, ctx as never));
  },
};

// Structural stand-in so this file typechecks without
// @cloudflare/workers-types (install it in a real project).
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}
