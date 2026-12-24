/**
 * createEmailPlugin — transactional email templates (RFC 0003 Phase 3.10).
 *
 * Mounts `/email-templates*` admin routes over the EmailTemplateStore port.
 * Rendering is pure; sending goes through the contracts `EmailPort`
 * adapters — honocube ships no SMTP/API client.
 */

import type { Plugin, PluginContext, EmailTemplate, EmailLayout, EmailPort, Jobs, PluginAuthorizeContext, PluginTenancyOptions, RuntimeKind, RuntimeStateConfig } from "@honocube/contracts";
import {
  guardPluginApp,
  requireTenant,
  tenantScopeMatches,
  isPluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import { renderEmailTemplate } from "./templates.js";
import { enqueueEmailSend } from "./jobs.js";
import type { EmailTemplateStore } from "./store.js";

export interface EmailPluginOptions {
  /**
   * Persistence port — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * store from `@honocube/email/drizzle`, your own port
   * implementation, or `createMemoryEmailTemplateStore()` as an
   * explicit dev/test choice.
   */
  store: EmailTemplateStore;
  /** Sending adapter (Resend/SES/…) — used by the optional /email-templates/:id/send route. */
  sender?: EmailPort;
  /**
   * Opt-in background sending: when a jobs client is configured, the
   * send route renders and enqueues one `email.send` job (answering
   * `{ success, queued, jobId }`) instead of sending inline, and the
   * queue owns retry/backoff/dead-lettering. Register
   * `createEmailSendJob({ sender })` in the jobs registry/runner —
   * the producer plugin then needs no `sender` of its own. Match
   * tenancy on both sides. When absent, behaviour is unchanged:
   * inline send, or 501 without a `sender`. See `./jobs.js`.
   */
  jobs?: Jobs;
  /** Total send attempts in jobs mode. Default 3. No effect inline. */
  maxAttempts?: number;
  /** Base backoff (ms) in jobs mode. Default 1000. No effect inline. */
  retryBackoffMs?: number;
  /**
   * Default layout used when a template has none. A template's
   * `layoutId` is an external reference to an operator-owned layout
   * (no layouts table ships); resolve it in your render path.
   */
  defaultLayout?: EmailLayout;
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createEmailPlugin(options: EmailPluginOptions): Plugin {
  if (!options?.store) {
    throw new Error(
      `createEmailPlugin: store is required — there is no implicit ` +
        `in-memory default. Pass the Drizzle store from ` +
        `"@honocube/email/drizzle", your own port implementation, ` +
        `or createMemoryEmailTemplateStore() as an explicit dev/test choice.`
    );
  }
  if (options.jobs !== undefined && typeof options.jobs?.enqueue !== "function") {
    throw new Error(
      `createEmailPlugin: jobs must be a jobs client with enqueue() ` +
        `(the contracts Jobs interface, e.g. createJobs from "@honocube/jobs"). ` +
        `Omit it for inline sending.`
    );
  }
  const store = options.store;
  const assertStore = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({ concern: "email.store", store, runtime, state });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage email templates." };

  return {
    name: "email",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/email-templates" }] },
    permissions: ["email:manage"],
    authorization,

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "email");
      (api as any).emailTemplateStore = store;


      // Every route: requireTenant first (403 unresolved), then scoped
      // store ops; another tenant's template is 404 for get/render/send/
      // delete and upserting over its id is 409 (C4).

      api.get("/email-templates", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = (await store.list(tenant.scope, { category: c.req.query("category") })).filter(
          (item) => tenantScopeMatches(tenant.scope, item.tenantId)
        );
        return c.json({ data: items, total: items.length });
      });

      api.get("/email-templates/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Email template not found" }, 404);
        }
        return c.json({ data: item });
      });

      api.post("/email-templates", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json().catch(() => ({}));
        if (!body.id || !body.subject) {
          return c.json({ error: "id and subject are required" }, 400);
        }
        const { tenantId: _bodyTenant, ...rest } = body;
        try {
          const saved = await store.upsert(
            { ...rest, tenantId: tenant.tenantId } as EmailTemplate,
            tenant.scope
          );
          return c.json({ data: saved }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.post("/email-templates/:id/render", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Email template not found" }, 404);
        }
        const body = await c.req.json().catch(() => ({}));
        const rendered = renderEmailTemplate(
          item,
          body.data || {},
          { layout: body.layout || options.defaultLayout } as any
        );
        return c.json({ data: rendered });
      });

      api.post("/email-templates/:id/send", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        if (!options.sender && !options.jobs) {
          return c.json({
            error: "No email sender configured. Pass createEmailPlugin({ sender }) — an EmailPort adapter (Resend/SES/…) — or { jobs } with createEmailSendJob({ sender }) registered in your runner.",
          }, 501);
        }
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Email template not found" }, 404);
        }
        const body = await c.req.json().catch(() => ({}));
        const rendered = renderEmailTemplate(item, body.data || {}, { layout: body.layout || options.defaultLayout } as any);
        if (options.jobs) {
          // Jobs mode: enqueue the rendered snapshot; the handler
          // sends in the consumer process. Enqueue failure = nothing
          // queued, so answer 502 and let the caller retry — never
          // silently fall back to an inline send the operator opted
          // out of.
          try {
            const result = await enqueueEmailSend(
              options.jobs,
              {
                to: body.to,
                subject: rendered.subject,
                html: rendered.html,
                text: rendered.text,
                templateId: item.id,
              },
              {
                tenantId: tenant.tenantId,
                idempotencyKey:
                  typeof body.idempotencyKey === "string" && body.idempotencyKey.trim() !== ""
                    ? body.idempotencyKey
                    : undefined,
                maxAttempts: options.maxAttempts,
                retryBackoffMs: options.retryBackoffMs,
              }
            );
            return c.json({
              success: true,
              queued: true,
              jobId: result.id,
              ...(result.deduplicated ? { deduplicated: true } : {}),
            });
          } catch (error: any) {
            return c.json(
              { error: `Failed to enqueue email send: ${error?.message ?? String(error)}` },
              502
            );
          }
        }
        await options.sender!.send({
          to: body.to,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        });
        return c.json({ success: true });
      });

      api.delete("/email-templates/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Email template not found" }, 404);
        }
        const removed = await store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Email template not found" }, 404);
        return c.json({ success: removed });
      });
    },
  };
}
