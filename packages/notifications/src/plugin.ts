/**
 * createNotificationsPlugin — event-driven notifications (RFC 0003 Phase 3.4).
 *
 * Mounts `/notifications*` (the caller's own per-user inbox) and
 * `/notification-rules*` admin routes, and dispatches rule matches
 * from the app's event bus to each recipient. Channels are `in_app`
 * and `email` only; email rendering/sending is `@honocube/email`'s
 * channel helper.
 */

import type {
  Plugin,
  PluginContext,
  NotificationRule,
  NotificationEmailHandler,
  NotificationRecipientResolver,
  InAppNotification,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  requireTenant,
  resolvePluginUserId,
  validateNotificationRule,
  tenantScopeMatches,
  isPluginTenantConflictError,
  singleTenantScope,
  assertStoreChoice,
} from "@honocube/contracts";
import {
  createNotificationEngine,
  type NotificationStore,
  type NotificationEngine,
} from "./engine.js";
import type { NotificationRuleStore } from "./rule-store.js";

export interface NotificationsPluginOptions {
  /**
   * Persistence ports — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * stores from `@honocube/notifications/drizzle`, your own port
   * implementations, or the memory factories as an explicit dev/test
   * choice.
   */
  store: NotificationStore;
  ruleStore: NotificationRuleStore;
  initialRules?: NotificationRule[];
  /**
   * Required: expands each rule audience (user/role/all) to recipients
   * from your user table/auth system. Notifications are per-user;
   * Honocube owns no user table.
   */
  resolveRecipients: NotificationRecipientResolver;
  /**
   * Email channel handler from `@honocube/email`
   * (`createNotificationEmailChannel(...)`). Needed only when a rule
   * uses the email channel.
   */
  emailChannel?: NotificationEmailHandler;
  /** Guards every /notifications and /notification-rules route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Cap for the in-memory dispatch history. */
  maxHistorySize?: number;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createNotificationsPlugin(
  options: NotificationsPluginOptions
): Plugin {
  if (!options?.store || !options?.ruleStore) {
    throw new Error(
      `createNotificationsPlugin: store and ruleStore are required — there is ` +
        `no implicit in-memory default. Pass the Drizzle stores from ` +
        `"@honocube/notifications/drizzle", your own port implementations, ` +
        `or createMemoryNotificationStore() / createMemoryNotificationRuleStore() ` +
        `as an explicit dev/test choice.`
    );
  }
  if (typeof options?.resolveRecipients !== "function") {
    throw new Error(
      `createNotificationsPlugin: resolveRecipients is required — notifications ` +
        `are per-user and Honocube owns no user table, so your resolver ` +
        `expands each rule audience (user/role/all) to recipients.`
    );
  }
  for (const rule of options.initialRules ?? []) {
    const invalid = validateNotificationRule(rule);
    if (invalid) throw new Error(`createNotificationsPlugin: initial rule "${rule?.id}": ${invalid}`);
  }
  if (options.tenancy?.mode !== "single") {
    for (const rule of options.initialRules ?? []) {
      if (!rule.tenantId) {
        throw new Error(
          `Initial notification rule "${rule.id}" has no tenantId. ` +
            'Set tenantId per rule, or opt into single-tenant mode with tenancy: { mode: "single" }.'
        );
      }
    }
  }
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStoreChoice({
      concern: "notifications.store",
      store: options.store,
      runtime: options.runtime,
      state: options.state,
    });
    assertStoreChoice({
      concern: "notifications.rule-store",
      store: options.ruleStore,
      runtime: options.runtime,
      state: options.state,
    });
  }
  let engine: NotificationEngine | undefined;

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage notifications." };

  return {
    name: "notifications",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/notifications" }, { prefix: "/notification-rules" }], events: true },
    permissions: ["notifications:manage"],
    authorization,

    register(ctx: PluginContext) {
      // The engine subscribes to ctx.eventBus itself — one dispatch path.
      const initialRules = (options.initialRules ?? []).map((rule) =>
        !rule.tenantId && options.tenancy?.mode === "single"
          ? { ...rule, tenantId: singleTenantScope(options.tenancy).tenantId }
          : rule
      );
      engine = createNotificationEngine({
        eventBus: ctx.eventBus,
        store: options.store,
        ruleStore: options.ruleStore,
        initialRules,
        resolveRecipients: options.resolveRecipients,
        emailChannel: options.emailChannel,
        maxHistorySize: options.maxHistorySize,
        tenancy: options.tenancy,
        runtime: ctx.runtime ?? options.runtime,
        state: ctx.state ?? options.state,
      });
      (ctx.app as any).notificationEngine = engine;

      const api = guardPluginApp(ctx.app, authorization, "notifications");

      // Inbox routes: requireTenant first (403 unresolved in multi
      // mode), then the caller's own user id from request context
      // (403 when unresolved — per-user inbox, fail-closed in single
      // mode too). Query/body never name the inbox owner, so another
      // user's notification is a 404, never readable/markable/deletable.
      const requireInbox = (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant;
        const recipientId = resolvePluginUserId(c);
        if (!recipientId) {
          return {
            ok: false as const,
            response: c.json(
              {
                error:
                  "user must be resolved from request context; the notification inbox is per-user and never falls back to a shared inbox.",
                code: "USER_REQUIRED",
              },
              403
            ),
          };
        }
        return { ok: true as const, scope: tenant.scope, tenantId: tenant.tenantId, recipientId };
      };

      api.get("/notifications", async (c: any) => {
        const inbox = requireInbox(c);
        if (!inbox.ok) return inbox.response;
        const readParam = c.req.query("read");
        const read = readParam !== undefined ? readParam === "true" : undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 50;
        const items = (await engine!.store.list(inbox.scope, inbox.recipientId, { read, limit })).filter(
          (n) => n.recipientId === inbox.recipientId && tenantScopeMatches(inbox.scope, n.tenantId)
        );
        // count(*) when the store supports it (perf B); custom stores
        // without count fall back to the scoped list length.
        const unreadCount = engine!.store.count
          ? await engine!.store.count(inbox.scope, inbox.recipientId, { read: false })
          : (await engine!.store.list(inbox.scope, inbox.recipientId, { read: false })).filter(
              (n) => n.recipientId === inbox.recipientId && tenantScopeMatches(inbox.scope, n.tenantId)
            ).length;
        return c.json({ data: items, total: items.length, unreadCount });
      });

      api.post("/notifications/:id/read", async (c: any) => {
        const inbox = requireInbox(c);
        if (!inbox.ok) return inbox.response;
        await c.req.json().catch(() => ({}));
        const updated = await engine!.store.markAsRead(c.req.param("id"), inbox.scope, inbox.recipientId);
        if (!updated) return c.json({ error: "Notification not found" }, 404);
        return c.json({ success: true });
      });

      api.post("/notifications/mark-all-read", async (c: any) => {
        const inbox = requireInbox(c);
        if (!inbox.ok) return inbox.response;
        await c.req.json().catch(() => ({}));
        const count = await engine!.store.markAllAsRead(inbox.scope, inbox.recipientId);
        return c.json({ success: true, updated: count });
      });

      api.delete("/notifications/:id", async (c: any) => {
        const inbox = requireInbox(c);
        if (!inbox.ok) return inbox.response;
        const removed = await engine!.store.delete(c.req.param("id"), inbox.scope, inbox.recipientId);
        if (!removed) return c.json({ error: "Notification not found" }, 404);
        return c.json({ success: removed });
      });

      // Rule routes are admin (authorize hook): requireTenant first,
      // another tenant's rule is 404, id reuse 409, and an invalid
      // audience/channel (slack/sms/…) is a loud 400.

      api.get("/notification-rules", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const rules = await engine!.getRules(c.req.query("resource"), tenant.scope);
        return c.json({ data: rules, total: rules.length });
      });

      api.post("/notification-rules", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        const invalid = validateNotificationRule({ enabled: true, ...rest });
        if (invalid) return c.json({ error: invalid, code: "NOTIFICATION_RULE_INVALID" }, 400);
        if (rest.id && (await engine!.getRule(rest.id, tenant.scope))) {
          return c.json({ error: "Notification rule id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const rule = await engine!.addRule(
            { enabled: true, ...rest, tenantId: tenant.tenantId },
            tenant.scope
          );
          return c.json({ data: rule }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.put("/notification-rules/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const { tenantId: _bodyTenant, ...rest } = (await c.req.json()) ?? {};
        try {
          const updated = await engine!.updateRule(c.req.param("id"), rest, tenant.scope);
          if (!updated) return c.json({ error: "Rule not found" }, 404);
          return c.json({ data: updated });
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          return c.json({ error: error?.message ?? String(error), code: "NOTIFICATION_RULE_INVALID" }, 400);
        }
      });

      api.delete("/notification-rules/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const removed = await engine!.removeRule(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Rule not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/notification-rules/test", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const invalid = validateNotificationRule(body.rule);
        if (invalid) return c.json({ error: invalid, code: "NOTIFICATION_RULE_INVALID" }, 400);
        return c.json(
          engine!.testRule({ ...body.rule, tenantId: tenant.tenantId }, body.mockEvent || {})
        );
      });
    },
  };
}

export { createMemoryNotificationRuleStore } from "./rule-store.js";
export type { NotificationRuleStore } from "./rule-store.js";
export type { NotificationStore, NotificationEngine, NotifyInput } from "./engine.js";
export { createNotificationEngine, createNotificationStore, createMemoryNotificationStore } from "./engine.js";
export type { InAppNotification };
