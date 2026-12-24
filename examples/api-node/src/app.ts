import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { createApp } from "@honocube/api";
import type { AppConfig, IdempotencyStorage } from "@honocube/api";
import { createAuditPlugin } from "@honocube/audit";
import type { AuditLogStore } from "@honocube/audit";
import { posts } from "./schema.js";

type AppContext = { role: "api-key" };

export interface CreateApiOptions {
  adapter: AppConfig<Record<string, never>, AppContext>["adapter"];
  /** Expected API key (from the API_KEY environment variable). */
  apiKey: string | undefined;
  /**
   * Declared deployment shape. "node-single" (default): one
   * long-lived process, in-memory defaults are correct.
   * "node-multi": several instances behind a load balancer —
   * implicit in-memory stores throw at startup; this example
   * already passes the shipped SQLite idempotency store, and you
   * must do the same for rate limiting / event bus / plugin stores
   * if you enable them.
   */
  runtime?: "node-single" | "node-multi";
  /**
   * Set true ONLY behind a reverse proxy (Caddy/nginx) that
   * overwrites x-forwarded-* headers. Default false: forwarded
   * headers are ignored, so clients cannot spoof another host/IP.
   */
  trustProxy?: boolean;
  /** Shared idempotency storage (shipped SQLite store — see index.ts). */
  idempotencyStorage: IdempotencyStorage;
  /**
   * Audit plugin store (required, explicit — see db.ts). The
   * table-owning plugin pattern end to end: gist/factory table in
   * schema.ts + migration, typed Drizzle adapter, plugin mounted
   * here, `audit: { enabled: true }` on the resource below.
   */
  auditStore: AuditLogStore;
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
 * Starter-grade shared secret, not user auth — swap in session/JWT
 * resolution (AppConfig.auth / getContext) for per-user identity.
 */
function apiKeyMiddleware(
  apiKey: string | undefined
): MiddlewareHandler {
  return async (c: Context, next) => {
    if (!apiKey) {
      return c.json(
        {
          success: false,
          error: {
            code: "API_KEY_NOT_CONFIGURED",
            message: "API_KEY is not set; refusing to serve unauthenticated.",
          },
        },
        500
      );
    }
    const provided = c.req.header("x-api-key") ?? "";
    if (!keysMatch(provided, apiKey)) {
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
 * systemd/load-balancer probes) plus the Honocube API (posts
 * resource + guarded docs) behind the API-key middleware. Nothing
 * here is `public: true`.
 */
export function createApi(options: CreateApiOptions) {
  const app = createApp<Record<string, never>, AppContext>({
    adapter: options.adapter,
    runtime: options.runtime ?? "node-single",
    trustProxy: options.trustProxy ?? false,
    idempotency: { enabled: true, storage: options.idempotencyStorage },
    plugins: [
      createAuditPlugin({
        store: options.auditStore,
        // Same API-key gate as the resource; /audit-logs is
        // fail-closed without an authorize hook.
        authorize: (_c, ctx) => ctx?.role === "api-key",
        // This starter is single-tenant (no tenancy configured);
        // say so explicitly instead of leaving routes to 403 on an
        // unresolved tenant. Multi-tenant apps drop this and the
        // plugin scopes every read to the resolved tenant.
        tenancy: { mode: "single" },
      }),
    ],
    middleware: [apiKeyMiddleware(options.apiKey)],
    getContext: () => ({ role: "api-key" }),
  });

  const postsResource = app.defineResource({
    name: "posts",
    table: posts,
    authorize: (ctx) => ctx?.role === "api-key",
    methods: ["list", "detail", "create", "update", "delete", "aggregate"],
    aggregate: { enabled: true },
    audit: { enabled: true },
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
        authorize: (_c: Context, ctx: AppContext) => ctx?.role === "api-key",
        path: "/docs",
        specPath: "/openapi.json",
        title: "Honocube Node API",
        version: "1.0.0",
      },
    }
  );

  const root = new Hono();
  root.get("/health", (c) => c.json({ success: true, data: { status: "ok" } }));
  root.route("/", api);
  return root;
}
