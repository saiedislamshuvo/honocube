import { desc, eq } from "drizzle-orm";
import type { InAppNotification, NotificationRule } from "@honocube/contracts";
import type { NotificationStore } from "./engine.js";
import type { NotificationRuleStore } from "./rule-store.js";

export function createDrizzleNotificationStore(options: { db: any; table: any }): NotificationStore {
  const { db, table } = options;
  const toRow = (n: InAppNotification) => ({
    id: n.id, ruleId: n.ruleId ?? null, title: n.title, body: n.body, severity: n.severity,
    resource: n.resource ?? null, recordId: n.recordId == null ? null : String(n.recordId),
    data: n.data === undefined ? null : JSON.stringify(n.data), read: n.read,
    createdAt: n.createdAt, tenantId: n.tenantId ?? null,
  });
  const fromRow = (r: any): InAppNotification => ({
    id: r.id, ruleId: r.ruleId ?? undefined, title: r.title, body: r.body, severity: r.severity,
    resource: r.resource ?? undefined, recordId: r.recordId ?? undefined,
    data: r.data ? JSON.parse(r.data) : undefined, read: Boolean(r.read),
    createdAt: Number(r.createdAt), tenantId: r.tenantId ?? undefined,
  });
  const store: NotificationStore = {
    async add(n) { await db.insert(table).values(toRow(n)); return n; },
    async list(filter = {}) {
      let rows = (await db.select().from(table).orderBy(desc(table.createdAt))).map(fromRow);
      if (filter.tenantId) rows = rows.filter((n: InAppNotification) => !n.tenantId || n.tenantId === filter.tenantId);
      if (filter.read !== undefined) rows = rows.filter((n: InAppNotification) => n.read === filter.read);
      return filter.limit && filter.limit > 0 ? rows.slice(0, filter.limit) : rows;
    },
    async get(id) {
      const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async markAsRead(id) {
      const existing = await store.get(id);
      if (!existing) return false;
      await db.update(table).set({ read: true }).where(eq(table.id, id));
      return true;
    },
    async markAllAsRead(tenantId) {
      let changed = 0;
      for (const item of await store.list({ read: false })) {
        if (!tenantId || item.tenantId === tenantId) {
          if (await store.markAsRead(item.id)) changed++;
        }
      }
      return changed;
    },
    async delete(id) {
      const existing = await store.get(id);
      if (!existing) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
    async clear() { await db.delete(table); },
  };
  return store;
}

export function createDrizzleNotificationRuleStore(options: { db: any; table: any }): NotificationRuleStore {
  const { db, table } = options;
  const toRow = (r: NotificationRule) => ({
    id: r.id, name: r.name, description: r.description ?? null, enabled: r.enabled,
    resource: r.resource, event: r.event ?? null, conditions: r.conditions ? JSON.stringify(r.conditions) : null,
    matchAll: r.matchAll ?? null, template: JSON.stringify(r.template), channels: JSON.stringify(r.channels),
    tenantId: r.tenantId ?? null,
  });
  const fromRow = (r: any): NotificationRule => ({
    id: r.id, name: r.name, description: r.description ?? undefined, enabled: Boolean(r.enabled),
    resource: r.resource, event: r.event ?? undefined,
    conditions: r.conditions ? JSON.parse(r.conditions) : undefined,
    matchAll: r.matchAll ?? undefined, template: JSON.parse(r.template), channels: JSON.parse(r.channels),
    tenantId: r.tenantId ?? undefined,
  });
  const store: NotificationRuleStore = {
    async add(rule) { await db.insert(table).values(toRow(rule)); return rule; },
    async get(id) {
      const [r] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return r ? fromRow(r) : undefined;
    },
    async list(resource) {
      const rules = (await db.select().from(table)).map(fromRow);
      return resource && resource !== "*" ? rules.filter((r: NotificationRule) => r.resource === "*" || r.resource === resource) : rules;
    },
    async update(id, updates) {
      const existing = await store.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      const existing = await store.get(id);
      if (!existing) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
  };
  return store;
}
