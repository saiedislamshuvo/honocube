import type { NotificationRuleStore } from "./rule-store.js";
import type {
  RuntimeKind,
  RuntimeStateConfig,
  NotificationRule,
  NotificationChannelType,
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
  tenantScopeMatches,
  scopeForEventTenant,
  SYSTEM_TENANT_SCOPE,
  PluginTenantConflictError,
  assertStoreChoice,
  tagMemoryStore,
} from "@honocube/contracts";

export type ChannelHandler = (notification: DispatchedNotification) => Promise<any> | any;

export interface NotificationStore {
  add(notification: InAppNotification): InAppNotification | Promise<InAppNotification>;
  // Every read/write takes an explicit tenant scope (C4): global
  // (unstamped) notifications are not in every tenant's list,
  // mark-all-read only touches the caller's tenant, and there is no
  // implicit all-tenants mode. Operator code passes SYSTEM scope.
  list(scope: PluginTenantScope, filter?: { read?: boolean; limit?: number }): InAppNotification[] | Promise<InAppNotification[]>;
  /**
   * Optional count without transferring rows (perf B): SQL stores answer
   * with count(*). Callers fall back to `list(...).length` when a custom
   * store does not implement it, so existing stores keep working.
   */
  count?(scope: PluginTenantScope, filter?: { read?: boolean }): number | Promise<number>;
  get(id: string, scope: PluginTenantScope): (InAppNotification | undefined) | Promise<InAppNotification | undefined>;
  markAsRead(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  markAllAsRead(scope: PluginTenantScope): number | Promise<number>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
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
  initialRules?: NotificationRule[];
  channelHandlers?: Record<string, ChannelHandler>;
  maxHistorySize?: number;
  /** Tenant isolation (C4/H7); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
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
  registerChannelHandler(type: NotificationChannelType | string, handler: ChannelHandler): void;
  getDispatchedHistory(limit?: number): DispatchedNotification[];
  processEvent(event: RealtimeEvent): Promise<DispatchedNotification[]>;
  testRule(rule: NotificationRule, mockEvent: any): { matched: boolean; rendered?: { title: string; body: string; severity: NotificationSeverity } };
}

export function createNotificationStore(): NotificationStore {
  const notifications = new Map<string, InAppNotification>();
  return tagMemoryStore({
    add(notification) {
      const existing = notifications.get(notification.id);
      if (existing && existing.tenantId !== notification.tenantId) {
        throw new PluginTenantConflictError();
      }
      notifications.set(notification.id, notification);
      return notification;
    },
    list(scope, filter = {}) {
      let items = [...notifications.values()].filter((n) =>
        tenantScopeMatches(scope, n.tenantId)
      );
      if (filter.read !== undefined) items = items.filter((n) => n.read === filter.read);
      items.sort((a, b) => b.createdAt - a.createdAt);
      if (filter.limit && filter.limit > 0) items = items.slice(0, filter.limit);
      return items;
    },
    count(scope, filter = {}) {
      let total = 0;
      for (const n of notifications.values()) {
        if (!tenantScopeMatches(scope, n.tenantId)) continue;
        if (filter.read !== undefined && n.read !== filter.read) continue;
        total++;
      }
      return total;
    },
    get(id, scope) {
      const n = notifications.get(id);
      return n && tenantScopeMatches(scope, n.tenantId) ? n : undefined;
    },
    markAsRead(id, scope) {
      const n = notifications.get(id);
      if (!n || !tenantScopeMatches(scope, n.tenantId)) return false;
      n.read = true;
      return true;
    },
    markAllAsRead(scope) {
      let count = 0;
      for (const n of notifications.values()) {
        if (tenantScopeMatches(scope, n.tenantId) && !n.read) { n.read = true; count++; }
      }
      return count;
    },
    delete(id, scope) {
      const n = notifications.get(id);
      if (!n || !tenantScopeMatches(scope, n.tenantId)) return false;
      return notifications.delete(id);
    },
    clear(scope) {
      for (const [id, n] of notifications) {
        if (tenantScopeMatches(scope, n.tenantId)) notifications.delete(id);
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
  const channelHandlers = new Map<string, ChannelHandler>();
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
  channelHandlers.set("in_app", async (notification) => {
    const item: InAppNotification = {
      id: notification.id,
      ruleId: notification.ruleId,
      title: notification.title,
      body: notification.body,
      severity: notification.severity,
      resource: notification.event?.resource,
      recordId: notification.event?.data?.id,
      data: notification.event?.data,
      read: false,
      createdAt: notification.timestamp,
      tenantId: notification.tenantId,
    };
    await store.add(item);
    eventBus?.publish({ type: "notification:received", resource: "notifications", data: item, tenantId: item.tenantId });
    return item;
  });
  for (const [type, handler] of Object.entries(options.channelHandlers ?? {})) {
    channelHandlers.set(type, handler);
  }

  const engine: NotificationEngine = {
    store,
    ruleStore,
    async addRule(rule, scope) {
      await initial;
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
      const { tenantId: _ignoredTenant, ...rest } = updates;
      const updated = await ruleStore.update(id, rest, scope);
      return updated && tenantScopeMatches(scope, updated.tenantId) ? updated : undefined;
    },
    async removeRule(id, scope = SYSTEM_TENANT_SCOPE) {
      await initial;
      if (!(await engine.getRule(id, scope))) return false;
      return ruleStore.delete(id, scope);
    },
    registerChannelHandler(type, handler) { channelHandlers.set(type, handler); },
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
        for (const channel of rule.channels) {
          const item: DispatchedNotification = {
            id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            ruleId: rule.id, channel, title, body, severity, event: effectiveEvent,
            timestamp: Date.now(), tenantId: effectiveTenantId,
          };
          const handler = channelHandlers.get(channel.type);
          if (!handler) item.error = `No handler registered for channel '${channel.type}'`;
          else {
            try {
              await handler(item);
            } catch (err) {
              item.error = err instanceof Error ? err.message : String(err);
            }
          }
          dispatched.unshift(item);
          if (dispatched.length > maxHistory) dispatched.pop();
          output.push(item);
        }
      }
      return output;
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
