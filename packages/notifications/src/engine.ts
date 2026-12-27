import type { NotificationRuleStore } from "./rule-store.js";
import type {
  RuntimeKind,
  RuntimeStateConfig,
  NotificationRule,
  NotificationAudience,
  NotificationChannelConfig,
  NotificationEmailHandler,
  NotificationRecipient,
  NotificationRecipientResolver,
  NotificationSeverity,
  InAppNotification,
  DispatchedNotification,
  RealtimeEvent,
  PluginTenantScope,
  PluginTenancyOptions,
} from "@honocube/contracts";
import {
  evaluateRule,
  renderNotification,
  validateNotificationRule,
  tenantScopeMatches,
  scopeForEventTenant,
  SYSTEM_TENANT_SCOPE,
  PluginTenantConflictError,
  assertStoreChoice,
  tagMemoryStore,
} from "@honocube/contracts";

/**
 * Per-user inbox store. Every read/write names the inbox owner
 * (`recipientId`) as well as the tenant scope: list/unread/read/delete
 * only ever touch that user's rows, in single and multi mode alike.
 * There is no tenant-wide inbox and no all-users read.
 */
export interface NotificationStore {
  add(notification: InAppNotification): InAppNotification | Promise<InAppNotification>;
  list(
    scope: PluginTenantScope,
    recipientId: string,
    filter?: { read?: boolean; limit?: number }
  ): InAppNotification[] | Promise<InAppNotification[]>;
  /**
   * Optional count without transferring rows (perf B): SQL stores answer
   * with count(*). Callers fall back to `list(...).length` when a custom
   * store does not implement it.
   */
  count?(
    scope: PluginTenantScope,
    recipientId: string,
    filter?: { read?: boolean }
  ): number | Promise<number>;
  get(
    id: string,
    scope: PluginTenantScope,
    recipientId: string
  ): (InAppNotification | undefined) | Promise<InAppNotification | undefined>;
  markAsRead(id: string, scope: PluginTenantScope, recipientId: string): boolean | Promise<boolean>;
  markAllAsRead(scope: PluginTenantScope, recipientId: string): number | Promise<number>;
  delete(id: string, scope: PluginTenantScope, recipientId: string): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope, recipientId: string): void | Promise<void>;
}

export interface NotificationEngineOptions {
  eventBus?: any;
  /**
   * Persistence ports — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * stores from `@honocube/notifications/drizzle`, your own port
   * implementations, or the memory factories as an explicit dev/test
   * choice.
   */
  store: NotificationStore;
  ruleStore: NotificationRuleStore;
  /**
   * Required: expands a rule audience (user/role/all) to concrete
   * recipients from your user table/auth system. Honocube owns no
   * user table and never guesses who "all" or a role means.
   */
  resolveRecipients: NotificationRecipientResolver;
  /**
   * Email channel handler — `@honocube/email`'s
   * `createNotificationEmailChannel(...)`. Required only when a rule
   * uses the email channel; such a rule without it fails loudly at
   * dispatch (error on the dispatched item), never silently.
   */
  emailChannel?: NotificationEmailHandler;
  initialRules?: NotificationRule[];
  maxHistorySize?: number;
  /** Tenant isolation (C4/H7); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export interface NotifyInput {
  audience: NotificationAudience;
  title: string;
  body: string;
  severity?: NotificationSeverity;
  /** Default `[{ type: "in_app" }]`. */
  channels?: NotificationChannelConfig[];
  resource?: string;
  recordId?: string | number;
  data?: any;
  tenantId?: string;
  /** Rule id stamped on rows, when the caller has one (automation). */
  ruleId?: string;
}

export interface NotificationEngine {
  store: NotificationStore;
  ruleStore: NotificationRuleStore;
  // Scope optional on this trusted facade (omitted = SYSTEM); plugin
  // routes always pass the caller's tenant scope.
  addRule(rule: NotificationRule, scope?: PluginTenantScope): NotificationRule | Promise<NotificationRule>;
  getRules(resource?: string, scope?: PluginTenantScope): NotificationRule[] | Promise<NotificationRule[]>;
  getRule(id: string, scope?: PluginTenantScope): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  updateRule(id: string, updates: Partial<NotificationRule>, scope?: PluginTenantScope): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  removeRule(id: string, scope?: PluginTenantScope): boolean | Promise<boolean>;
  getDispatchedHistory(limit?: number): DispatchedNotification[];
  processEvent(event: RealtimeEvent): Promise<DispatchedNotification[]>;
  /** Direct per-user dispatch (automation's send_notification uses this). */
  notify(input: NotifyInput): Promise<DispatchedNotification[]>;
  testRule(rule: NotificationRule, mockEvent: any): { matched: boolean; rendered?: { title: string; body: string; severity: NotificationSeverity } };
}

function requireRecipientId(recipientId: unknown): string {
  if (typeof recipientId !== "string" || recipientId.trim() === "") {
    throw new Error("notification recipientId is required — notifications are per-user, there is no shared inbox");
  }
  return recipientId;
}

export function createNotificationStore(): NotificationStore {
  const notifications = new Map<string, InAppNotification>();
  const own = (n: InAppNotification, scope: PluginTenantScope, recipientId: string) =>
    tenantScopeMatches(scope, n.tenantId) && n.recipientId === recipientId;
  return tagMemoryStore({
    add(notification) {
      requireRecipientId(notification.recipientId);
      const existing = notifications.get(notification.id);
      if (
        existing &&
        (existing.tenantId !== notification.tenantId ||
          existing.recipientId !== notification.recipientId)
      ) {
        throw new PluginTenantConflictError();
      }
      notifications.set(notification.id, notification);
      return notification;
    },
    list(scope, recipientId, filter = {}) {
      requireRecipientId(recipientId);
      let items = [...notifications.values()].filter((n) => own(n, scope, recipientId));
      if (filter.read !== undefined) items = items.filter((n) => n.read === filter.read);
      items.sort((a, b) => b.createdAt - a.createdAt);
      if (filter.limit && filter.limit > 0) items = items.slice(0, filter.limit);
      return items;
    },
    count(scope, recipientId, filter = {}) {
      requireRecipientId(recipientId);
      let total = 0;
      for (const n of notifications.values()) {
        if (!own(n, scope, recipientId)) continue;
        if (filter.read !== undefined && n.read !== filter.read) continue;
        total++;
      }
      return total;
    },
    get(id, scope, recipientId) {
      requireRecipientId(recipientId);
      const n = notifications.get(id);
      return n && own(n, scope, recipientId) ? n : undefined;
    },
    markAsRead(id, scope, recipientId) {
      requireRecipientId(recipientId);
      const n = notifications.get(id);
      if (!n || !own(n, scope, recipientId)) return false;
      n.read = true;
      return true;
    },
    markAllAsRead(scope, recipientId) {
      requireRecipientId(recipientId);
      let count = 0;
      for (const n of notifications.values()) {
        if (own(n, scope, recipientId) && !n.read) { n.read = true; count++; }
      }
      return count;
    },
    delete(id, scope, recipientId) {
      requireRecipientId(recipientId);
      const n = notifications.get(id);
      if (!n || !own(n, scope, recipientId)) return false;
      return notifications.delete(id);
    },
    clear(scope, recipientId) {
      requireRecipientId(recipientId);
      for (const [id, n] of notifications) {
        if (own(n, scope, recipientId)) notifications.delete(id);
      }
    },
  }, "notifications.store");
}

/** Explicit in-memory choice (dev/test); the engine never defaults to it. */
export const createMemoryNotificationStore = createNotificationStore;

export function createNotificationEngine(options: NotificationEngineOptions): NotificationEngine {
  if (!options?.store || !options?.ruleStore) {
    throw new Error(
      `createNotificationEngine: store and ruleStore are required — there is ` +
        `no implicit in-memory default. Pass the Drizzle stores from ` +
        `"@honocube/notifications/drizzle", your own port implementations, ` +
        `or createMemoryNotificationStore() / createMemoryNotificationRuleStore() ` +
        `as an explicit dev/test choice.`
    );
  }
  if (typeof options.resolveRecipients !== "function") {
    throw new Error(
      `createNotificationEngine: resolveRecipients is required — notifications ` +
        `are per-user and Honocube owns no user table, so your resolver ` +
        `expands each rule audience (user/role/all) to recipients.`
    );
  }
  for (const rule of options.initialRules ?? []) {
    const invalid = validateNotificationRule(rule);
    if (invalid) throw new Error(`createNotificationEngine: initial rule "${rule?.id}": ${invalid}`);
  }
  // Fail-fast defaults (P0.6): an explicitly passed memory store is
  // allowed with a warning under workers/node-multi; it is never
  // chosen implicitly.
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
  const store = options.store;
  const dispatched: DispatchedNotification[] = [];
  const maxHistory = options.maxHistorySize || 500;
  const eventBus = options.eventBus;
  const initialRules = (options.initialRules ?? []).map((rule) =>
    !rule.tenantId && options.tenancy?.mode === "single"
      ? { ...rule, tenantId: scopeForEventTenant(undefined, options.tenancy)!.tenantId }
      : rule
  );
  const ruleStore = options.ruleStore;
  // Seed initial rules into the provided store (idempotent re-add of
  // the same id/tenant); awaited before dispatch and rule reads.
  const initial = Promise.all(initialRules.map((rule) => ruleStore.add(rule)));
  initial.catch(() => undefined);

  const dispatch = async (input: {
    rule: NotificationRule;
    title: string;
    body: string;
    severity: NotificationSeverity;
    event: any;
    tenantId?: string;
  }): Promise<DispatchedNotification[]> => {
    const { rule } = input;
    const invalid = validateNotificationRule(rule);
    const output: DispatchedNotification[] = [];
    const record = (item: DispatchedNotification) => {
      dispatched.unshift(item);
      if (dispatched.length > maxHistory) dispatched.pop();
      output.push(item);
    };
    if (invalid) {
      // A stored rule from before the clean break (slack channel, no
      // audience): fail loud on the dispatch record, deliver nothing.
      record({
        id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        ruleId: rule.id,
        recipient: { id: "" },
        channel: rule.channels?.[0] ?? { type: "in_app" },
        title: input.title,
        body: input.body,
        severity: input.severity,
        event: input.event,
        timestamp: Date.now(),
        tenantId: input.tenantId,
        error: invalid,
      });
      return output;
    }
    let recipients: NotificationRecipient[];
    try {
      const resolved = await options.resolveRecipients(rule.audience, {
        tenantId: options.tenancy?.mode === "single" ? undefined : input.tenantId,
        rule,
        event: input.event,
      });
      const byId = new Map<string, NotificationRecipient>();
      for (const recipient of resolved ?? []) {
        const id = requireRecipientId(recipient?.id);
        if (!byId.has(id)) byId.set(id, { ...recipient, id });
      }
      recipients = [...byId.values()];
    } catch (err) {
      record({
        id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        ruleId: rule.id,
        recipient: { id: "" },
        channel: rule.channels[0] ?? { type: "in_app" },
        title: input.title,
        body: input.body,
        severity: input.severity,
        event: input.event,
        timestamp: Date.now(),
        tenantId: input.tenantId,
        error: `resolveRecipients failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return output;
    }
    for (const recipient of recipients) {
      for (const channel of rule.channels) {
        const item: DispatchedNotification = {
          id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          ruleId: rule.id,
          recipient,
          channel,
          title: input.title,
          body: input.body,
          severity: input.severity,
          event: input.event,
          timestamp: Date.now(),
          tenantId: input.tenantId,
        };
        try {
          if (channel.type === "in_app") {
            const row: InAppNotification = {
              id: item.id,
              recipientId: recipient.id,
              ruleId: rule.id,
              title: input.title,
              body: input.body,
              severity: input.severity,
              resource: input.event?.resource,
              recordId: input.event?.data?.id ?? input.event?.recordId,
              data: input.event?.data,
              read: false,
              createdAt: item.timestamp,
              tenantId: input.tenantId,
            };
            await store.add(row);
            eventBus?.publish({
              type: "notification:received",
              resource: "notifications",
              data: row,
              tenantId: row.tenantId,
            });
          } else if (channel.type === "email") {
            if (!options.emailChannel) {
              throw new Error(
                "rule uses the email channel but no emailChannel handler is configured " +
                  "(pass createNotificationEmailChannel(...) from @honocube/email)"
              );
            }
            await options.emailChannel(item);
          }
        } catch (err) {
          item.error = err instanceof Error ? err.message : String(err);
        }
        record(item);
      }
    }
    return output;
  };

  const engine: NotificationEngine = {
    store,
    ruleStore,
    async addRule(rule, scope) {
      await initial;
      const invalid = validateNotificationRule(rule);
      if (invalid) throw new Error(invalid);
      if (scope && scope.mode !== "system") {
        if (rule.tenantId && !tenantScopeMatches(scope, rule.tenantId)) {
          throw new PluginTenantConflictError("Rule tenant does not match the caller's tenant scope.");
        }
        rule = { ...rule, tenantId: scope.tenantId };
      } else if (!rule.tenantId && options.tenancy?.mode === "single") {
        rule = { ...rule, tenantId: scopeForEventTenant(undefined, options.tenancy)!.tenantId };
      }
      if (!rule.id) {
        rule = { ...rule, id: `nrule_${Date.now()}_${Math.random().toString(36).substring(2, 9)}` };
      }
      return ruleStore.add(rule, scope);
    },
    async getRules(resource, scope = SYSTEM_TENANT_SCOPE) {
      await initial;
      const rules = await ruleStore.list(scope, resource);
      return rules.filter((r) => tenantScopeMatches(scope, r.tenantId));
    },
    async getRule(id, scope = SYSTEM_TENANT_SCOPE) {
      await initial;
      const rule = await ruleStore.get(id, scope);
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    async updateRule(id, updates, scope = SYSTEM_TENANT_SCOPE) {
      await initial;
      const existing = await engine.getRule(id, scope);
      if (!existing) return undefined;
      const { tenantId: _ignoredTenant, ...rest } = updates;
      const invalid = validateNotificationRule({ ...existing, ...rest });
      if (invalid) throw new Error(invalid);
      const updated = await ruleStore.update(id, rest, scope);
      return updated && tenantScopeMatches(scope, updated.tenantId) ? updated : undefined;
    },
    async removeRule(id, scope = SYSTEM_TENANT_SCOPE) {
      await initial;
      if (!(await engine.getRule(id, scope))) return false;
      return ruleStore.delete(id, scope);
    },
    getDispatchedHistory(limit = 100) { return dispatched.slice(0, limit); },
    async processEvent(event) {
      await initial;
      const effectiveTenantId =
        event.tenantId ??
        (options.tenancy?.mode === "single"
          ? scopeForEventTenant(undefined, options.tenancy)!.tenantId
          : undefined);
      const effectiveEvent = { ...event, tenantId: effectiveTenantId };
      // Dispatch passes the event resource (perf B) so SQL stores only
      // return wildcard + matching rules; evaluateRule still decides.
      const matching = (await ruleStore.list(SYSTEM_TENANT_SCOPE, event.resource)).filter((rule) =>
        evaluateRule(rule, effectiveEvent)
      );
      const output: DispatchedNotification[] = [];
      for (const rule of matching) {
        const { title, body, severity } = renderNotification(rule, effectiveEvent);
        output.push(
          ...(await dispatch({ rule, title, body, severity, event: effectiveEvent, tenantId: effectiveTenantId }))
        );
      }
      return output;
    },
    async notify(input) {
      await initial;
      const tenantId =
        input.tenantId ??
        (options.tenancy?.mode === "single"
          ? scopeForEventTenant(undefined, options.tenancy)!.tenantId
          : undefined);
      if (options.tenancy?.mode !== "single" && !tenantId) {
        throw new Error("notify: tenantId is required when tenancy is enabled (fail-closed)");
      }
      const rule: NotificationRule = {
        id: input.ruleId ?? "direct",
        name: "direct",
        enabled: true,
        resource: input.resource ?? "*",
        audience: input.audience,
        template: { title: input.title, body: input.body, severity: input.severity },
        channels: input.channels ?? [{ type: "in_app" }],
        tenantId,
      };
      return dispatch({
        rule,
        title: input.title,
        body: input.body,
        severity: input.severity ?? "info",
        event: {
          resource: input.resource,
          recordId: input.recordId,
          data: input.data ?? (input.recordId !== undefined ? { id: input.recordId } : undefined),
          tenantId,
        },
        tenantId,
      });
    },
    testRule(rule, mockEvent) {
      const event = {
        resource: rule.resource === "*" ? "test" : rule.resource,
        type: rule.event && rule.event !== "*" ? rule.event : "create",
        data: mockEvent?.data || mockEvent,
        ...mockEvent,
        // Preview evaluates as the rule's tenant unless the mock says otherwise.
        tenantId: mockEvent?.tenantId ?? rule.tenantId,
      };
      if (!evaluateRule(rule, event)) return { matched: false };
      return { matched: true, rendered: renderNotification(rule, event) };
    },
  };
  eventBus?.subscribe("*", (event: RealtimeEvent) => {
    if (event.resource === "notifications") return;
    void engine.processEvent(event).catch((err) => console.error("[HonoCube Notifications] Event processing failed:", err));
  });
  return engine;
}
