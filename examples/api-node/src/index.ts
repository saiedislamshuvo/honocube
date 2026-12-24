import { createApi } from "./app.js";
import { createDb } from "./db.js";

/**
 * Node entrypoint.
 *
 * Serving shape: Honocube returns a standard Hono app; on Node you
 * serve it with @hono/node-server:
 *
 *   import { serve } from "@hono/node-server";
 *   serve({ fetch: api.fetch, port });
 *
 * @hono/node-server is deliberately NOT a dependency of this
 * monorepo example (install it in your project:
 * `npm install @hono/node-server`), so it is loaded with a dynamic
 * import and a clear error when missing. Everything else — the API
 * itself — runs and is tested without it via `api.request(...)`.
 */
const port = Number(process.env.PORT ?? 3000);
const databaseUrl = process.env.DATABASE_URL ?? "file:./data/app.db";
const runtime =
  process.env.HONOCUBE_RUNTIME === "node-multi" ? "node-multi" : "node-single";

const { adapter, idempotencyStorage, auditStore } = createDb(databaseUrl);

export const api = createApi({
  adapter,
  apiKey: process.env.API_KEY,
  runtime,
  // Only behind Caddy/nginx overwriting x-forwarded-* (deploy/).
  trustProxy: process.env.TRUST_PROXY === "true",
  idempotencyStorage,
  auditStore,
});

async function main(): Promise<void> {
  let serve: (options: { fetch: typeof api.fetch; port: number }) => unknown;
  try {
    // Variable specifier: keeps typecheck/bundlers from requiring
    // the package in this repo; your project installs it for real.
    const specifier = "@hono/node-server";
    ({ serve } = (await import(/* @vite-ignore */ specifier)) as {
      serve: typeof serve;
    });
  } catch {
    console.error(
      "@hono/node-server is not installed. Run `npm install @hono/node-server` " +
        "in your project, then start again. (The API app itself is exported as `api`.)"
    );
    process.exitCode = 1;
    return;
  }
  serve({ fetch: api.fetch, port });
  console.log(`Honocube API listening on http://localhost:${port} (runtime: ${runtime})`);
}

// Run only when executed directly, not when imported by tests/tools.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
