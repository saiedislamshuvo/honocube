/**
 * createEmailPlugin — transactional email templates (RFC 0003 Phase 3.10).
 *
 * Mounts `/email-templates*` admin routes over the EmailTemplateStore port.
 * Rendering is pure; sending goes through the contracts `EmailPort`
 * adapters — honocube ships no SMTP/API client.
 */

import type { Plugin, PluginContext, EmailTemplate, EmailLayout, EmailPort } from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import { renderEmailTemplate } from "./templates.js";
import type { EmailTemplateStore } from "./store.js";
import { createMemoryEmailTemplateStore } from "./store.js";

export interface EmailPluginOptions {
  store?: EmailTemplateStore;
  /** Sending adapter (Resend/SES/…) — used by the optional /email-templates/:id/send route. */
  sender?: EmailPort;
  /** Default layout used when a template has none. */
  defaultLayout?: EmailLayout;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createEmailPlugin(options: EmailPluginOptions = {}): Plugin {
  const store = options.store ?? createMemoryEmailTemplateStore();

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage email templates." };

  return {
    name: "email",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/email-templates" }] },
    permissions: ["email:manage"],
    authorization,

    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "email");
      (api as any).emailTemplateStore = store;


      api.get("/email-templates", async (c: any) => {
        const items = await store.list({ category: c.req.query("category") });
        return c.json({ data: items, total: items.length });
      });

      api.get("/email-templates/:id", async (c: any) => {
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Email template not found" }, 404);
        return c.json({ data: item });
      });

      api.post("/email-templates", async (c: any) => {
        const body = await c.req.json().catch(() => ({}));
        if (!body.id || !body.subject) {
          return c.json({ error: "id and subject are required" }, 400);
        }
        const saved = await store.upsert({ ...body, tenantId: resolvedTenantId(c) } as EmailTemplate);
        return c.json({ data: saved }, 201);
      });

      api.post("/email-templates/:id/render", async (c: any) => {
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Email template not found" }, 404);
        const body = await c.req.json().catch(() => ({}));
        const rendered = renderEmailTemplate(
          item,
          body.data || {},
          { layout: body.layout || options.defaultLayout } as any
        );
        return c.json({ data: rendered });
      });

      api.post("/email-templates/:id/send", async (c: any) => {
        if (!options.sender) {
          return c.json({
            error: "No email sender configured. Pass createEmailPlugin({ sender }) — an EmailPort adapter (Resend/SES/…).",
          }, 501);
        }
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Email template not found" }, 404);
        const body = await c.req.json().catch(() => ({}));
        const rendered = renderEmailTemplate(item, body.data || {}, { layout: body.layout || options.defaultLayout } as any);
        await options.sender.send({
          to: body.to,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        });
        return c.json({ success: true });
      });

      api.delete("/email-templates/:id", async (c: any) => {
        return c.json({ success: await store.delete(c.req.param("id")) });
      });
    },
  };
}
