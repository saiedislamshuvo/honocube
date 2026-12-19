import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { createApp } from "@honocube/api";
import type { AppConfig, IdempotencyStorage } from "@honocube/api";
import { posts } from "./schema.js";

/** Bindings this Worker expects (wrangler.jsonc + `wrangler secret put`). */
export type Env = {
  /**
   * D1 database binding. Typed structurally so this example
   * typechecks without @cloudflare/workers-types; install that
   * package in a real project and replace this with `D1Database`.
   */
  DB: {
    prepare: (sql: string) => {
      bind: (...params: unknown[]) => {
        all: () => Promise<unknown>;
        run: () => Promise<unknown>;
      };
    };
    batch: (statements: unknown[]) => Promise<unknown[]>;
  };
  /** Shared secret clients send as the `x-api-key` header. */
  API_KEY: string;
};

type AppContext = { role: "api-key" };

export interface CreateApiOptions {
  /**
   * Database adapter, or a per-request factory `(c) => adapter`.
   * The factory form is how Workers code reaches the D1 binding,
   * which only exists on the request context (`c.env.DB`).
   */
  adapter: AppConfig<Env, AppContext>["adapter"];
  /** Resolves the expected API key for a request (from env/secret). */
  getApiKey: (c: Context<{ Bindings: Env }>) => string | undefined;
  /**
   * Shared idempotency storage. Required in practice on Workers:
   * the implicit in-memory default throws at startup under
   * `runtime: "workers"` (one map per isolate would split the key
   * space). Pass `createSqliteIdempotencyStorage(...)` — see index.ts.
   */
  idempotencyStorage: IdempotencyStorage;
}

/** Length-checked constant-time comparison for the API key. */
function keysMatch(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * API-key gate. Runs as createApp global middleware, so it covers
 * resource routes AND the docs/spec routes. Fail-closed: when no
 * key is configured the API answers 500 instead of opening up.
 * This is a starter-grade shared secret, not user auth — swap in
 * your session/JWT resolution (AppConfig.auth / getContext) for
 * per-user identity.
 */
function apiKeyMiddleware(
  getApiKey: CreateApiOptions["getApiKey"]
): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const expected = getApiKey(c);
    if (!expected) {
      return c.json(
        {
          success: false,
          error: {
            code: "API_KEY_NOT_CONFIGURED",
            message: "API_KEY secret is not set; refusing to serve unauthenticated.",
          },
        },
        500
      );
    }
    const provided = c.req.header("x-api-key") ?? "";
    if (!keysMatch(provided, expected)) {
      return c.json(
        {
          success: false,
          error: { code: "UNAUTHORIZED", message: "Missing or invalid x-api-key header." },
        },
        401
      );
    }
    await next();
  };
}

/**
 * Builds the deployable API: GET /health (unauthenticated, for
 * platform probes) plus the Honocube API (posts resource + guarded
 * docs) behind the API-key middleware. Nothing here is
 * `public: true` — resource and docs both require the key.
 */
export function createApi(options: CreateApiOptions) {
  const app = createApp<Env, AppContext>({
    adapter: options.adapter,
    // Declare the deployment shape: implicit in-memory stores
    // (rate limit, idempotency, event bus, plugin stores) throw at
    // startup on Workers instead of silently splitting per isolate.
    runtime: "workers",
    // D1 batches atomically but has no interactive transaction.
    // The write guard makes compare-and-swap writes (If-Match
    // version checks) abort the whole batch on mismatch. Requires
    // the honocube_write_guard table (migration 0001).
    atomicity: { writeGuard: true },
    idempotency: { enabled: true, storage: options.idempotencyStorage },
    middleware: [apiKeyMiddleware(options.getApiKey)],
    // The middleware already proved the caller holds the key; the
    // context is the capability snapshot resource/docs policy reads.
    getContext: () => ({ role: "api-key" }),
  });

  const postsResource = app.defineResource({
    name: "posts",
    table: posts,
    // Fail-closed by default; this authorize is the explicit policy.
    // (Not `public: true` — that is demo-only.)
    authorize: (ctx) => ctx?.role === "api-key",
    methods: ["list", "detail", "create", "update", "delete", "aggregate"],
    aggregate: { enabled: true },
    versionControl: { field: "version" },
    validator: z.object({
      title: z.string().min(3),
      content: z.string().optional(),
    }),
  });

  const api = app.defineApi(
    { posts: postsResource },
    {
      docs: {
        // Docs are fail-closed too: same key, checked via authorize.
        authorize: (_c: Context<{ Bindings: Env }>, ctx: AppContext) => ctx?.role === "api-key",
        path: "/docs",
        specPath: "/openapi.json",
        title: "Honocube Workers API",
        version: "1.0.0",
      },
    }
  );

  const root = new Hono<{ Bindings: Env }>();
  root.get("/health", (c) => c.json({ success: true, data: { status: "ok" } }));
  root.route("/", api);
  return root;
}
