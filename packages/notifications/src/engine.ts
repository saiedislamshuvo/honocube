import type { NotificationRuleStore } from "./rule-store.js";
import { createMemoryNotificationRuleStore } from "./rule-store.js";
import type {
  NotificationRule,
  NotificationChannelType,
  NotificationSeverity,
  InAppNotification,
  DispatchedNotification,
  RealtimeEvent,
} from "@honocube/contracts";
import { evaluateRule, renderNotification } from "@honocube/contracts";

export type ChannelHandler = (notification: DispatchedNotification) => Promise<any> | any;

export interface NotificationStore {
  add(notification: InAppNotification): InAppNotification | Promise<InAppNotification>;
  list(filter?: { tenantId?: string; read?: boolean; limit?: number }): InAppNotification[] | Promise<InAppNotification[]>;
  get(id: string): (InAppNotification | undefined) | Promise<InAppNotification | undefined>;
  markAsRead(id: string): boolean | Promise<boolean>;
  markAllAsRead(tenantId?: string): number | Promise<number>;
  delete(id: string): boolean | Promise<boolean>;
  clear(): void | Promise<void>;
}

export interface NotificationEngineOptions {
  eventBus?: any;
  store?: NotificationStore;
  ruleStore?: NotificationRuleStore;
  initialRules?: NotificationRule[];
  channelHandlers?: Record<string, ChannelHandler>;
  maxHistorySize?: number;
}

export interface NotificationEngine {
  store: NotificationStore;
  ruleStore: NotificationRuleStore;
  addRule(rule: NotificationRule): NotificationRule | Promise<NotificationRule>;
  getRules(resource?: string): NotificationRule[] | Promise<NotificationRule[]>;
  getRule(id: string): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  updateRule(id: string, updates: Partial<NotificationRule>): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  removeRule(id: string): boolean | Promise<boolean>;
  registerChannelHandler(type: NotificationChannelType | string, handler: ChannelHandler): void;
  getDispatchedHistory(limit?: number): DispatchedNotification[];
  processEvent(event: RealtimeEvent): Promise<DispatchedNotification[]>;
  testRule(rule: NotificationRule, mockEvent: any): { matched: boolean; rendered?: { title: string; body: string; severity: NotificationSeverity } };
}

export function createNotificationStore(): NotificationStore {
  const notifications = new Map<string, InAppNotification>();
  return {
    add(notification) { notifications.set(notification.id, notification); return notification; },
    list(filter = {}) {
      let items = [...notifications.values()];
      if (filter.tenantId) items = items.filter((n) => !n.tenantId || n.tenantId === filter.tenantId);
      if (filter.read !== undefined) items = items.filter((n) => n.read === filter.read);
      items.sort((a, b) => b.createdAt - a.createdAt);
      if (filter.limit && filter.limit > 0) items = items.slice(0, filter.limit);
      return items;
    },
    get(id) { return notifications.get(id); },
    markAsRead(id) { const n = notifications.get(id); if (!n) return false; n.read = true; return true; },
    markAllAsRead(tenantId) {
      let count = 0;
      for (const n of notifications.values()) {
        if ((!tenantId || n.tenantId === tenantId) && !n.read) { n.read = true; count++; }
      }
      return count;
    },
    delete(id) { return notifications.delete(id); },
    clear() { notifications.clear(); },
  };
}

export function createNotificationEngine(options: NotificationEngineOptions = {}): NotificationEngine {
  const store = options.store || createNotificationStore();
  const channelHandlers = new Map<string, ChannelHandler>();
  const dispatched: DispatchedNotification[] = [];
  const maxHistory = options.maxHistorySize || 500;
  const eventBus = options.eventBus;
  const ruleStore = options.ruleStore || createMemoryNotificationRuleStore(options.initialRules);
  const initial = options.ruleStore
    ? Promise.all((options.initialRules ?? []).map((rule) => ruleStore.add(rule)))
    : Promise.resolve([]);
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
    async addRule(rule) { await initial; return ruleStore.add(rule); },
    async getRules(resource) { await initial; return ruleStore.list(resource); },
    async getRule(id) { await initial; return ruleStore.get(id); },
    async updateRule(id, updates) { await initial; return ruleStore.update(id, updates); },
    async removeRule(id) { await initial; return ruleStore.delete(id); },
    registerChannelHandler(type, handler) { channelHandlers.set(type, handler); },
    getDispatchedHistory(limit = 100) { return dispatched.slice(0, limit); },
    async processEvent(event) {
      await initial;
      const matching = (await ruleStore.list()).filter((rule) => evaluateRule(rule, event));
      const output: DispatchedNotification[] = [];
      for (const rule of matching) {
        const { title, body, severity } = renderNotification(rule, event);
        for (const channel of rule.channels) {
          const item: DispatchedNotification = {
            id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            ruleId: rule.id, channel, title, body, severity, event,
            timestamp: Date.now(), tenantId: event.tenantId,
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
