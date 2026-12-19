import { desc, eq, and, or, isNull, sql } from "drizzle-orm";
import type { InAppNotification, NotificationRule, PluginTenantScope } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  PluginTenantConflictError,
} from "@honocube/contracts";

const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;
const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};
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
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: NotificationStore = {
    async add(n) {
      const existing = await getRaw(n.id);
      if (existing && existing.tenantId !== n.tenantId) throw new PluginTenantConflictError();
      if (existing) await db.update(table).set(toRow(n)).where(eq(table.id, n.id));
      else await db.insert(table).values(toRow(n));
      return n;
    },
    async list(scope, filter = {}) {
      // read + limit in SQL (perf B): a limit=50 inbox page no longer
      // transfers the tenant's whole notification history. JS filters
      // below stay as the tenant/read backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (filter.read !== undefined) conds.push(eq(table.read, filter.read));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      query = query.orderBy(desc(table.createdAt));
      if (filter.limit && filter.limit > 0) query = query.limit(filter.limit);
      let rows = (await query).map(fromRow).filter(
        (n: InAppNotification) => tenantScopeMatches(scope, n.tenantId)
      );
      if (filter.read !== undefined) rows = rows.filter((n: InAppNotification) => n.read === filter.read);
      return filter.limit && filter.limit > 0 ? rows.slice(0, filter.limit) : rows;
    },
    async count(scope, filter = {}) {
      // count(*) in SQL (perf B) — the unread badge must not transfer
      // every unread row just to measure its length. No tenant column +
      // multi-tenant scope fails closed (there is no JS backstop here).
      if (!table.tenantId && scope.mode === "multi") return 0;
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (filter.read !== undefined) conds.push(eq(table.read, filter.read));
      let query = db.select({ value: sql`count(*)` }).from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const [row] = await query;
      return Number(row?.value ?? 0);
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
        .limit(1);
      const item = row ? fromRow(row) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async markAsRead(id, scope) {
      const existing = await store.get(id, scope);
      if (!existing) return false;
      await db
        .update(table)
        .set({ read: true })
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return true;
    },
    async markAllAsRead(scope) {
      // One UPDATE (perf B), not list + per-row get/update. The tenant
      // predicate is in the WHERE, so only the caller's unread rows
      // change; the count comes from RETURNING where the dialect has
      // it (SQLite/Postgres) or the driver result packet (MySQL).
      // No tenant column + multi-tenant scope fails closed.
      if (!table.tenantId && scope.mode === "multi") return 0;
      const cond = andAll([tenantCond(scope, table.tenantId), eq(table.read, false)]);
      let query = db.update(table).set({ read: true }).$dynamic();
      if (cond) query = query.where(cond);
      if (typeof query.returning === "function") {
        const rows = await query.returning({ id: table.id });
        return rows.length;
      }
      const raw: any = await query;
      const changed = Number(
        raw?.affectedRows ?? raw?.rowsAffected ?? raw?.rowCount ?? raw?.changes ?? raw?.meta?.changes ?? 0
      );
      return Number.isFinite(changed) ? changed : 0;
    },
    async delete(id, scope) {
      const existing = await store.get(id, scope);
      if (!existing) return false;
      await db.delete(table).where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope, table.tenantId);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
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
  const getRaw = async (id: string) => {
    const [r] = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return r ? fromRow(r) : undefined;
  };
  const store: NotificationRuleStore = {
    async add(rule, scope) {
      const existing = await getRaw(rule.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), rule.tenantId, scope);
      if (existing) await db.update(table).set(toRow(rule)).where(eq(table.id, rule.id));
      else await db.insert(table).values(toRow(rule));
      return rule;
    },
    async get(id, scope) {
      const [r] = await db
        .select()
        .from(table)
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
        .limit(1);
      const rule = r ? fromRow(r) : undefined;
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    async list(scope, resource) {
      // Resource predicate in SQL (perf B), JS filters as backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (resource && resource !== "*") {
        conds.push(or(eq(table.resource, "*"), eq(table.resource, resource)));
      }
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const rules = (await query).map(fromRow).filter((r: NotificationRule) =>
        tenantScopeMatches(scope, r.tenantId)
      );
      return resource && resource !== "*" ? rules.filter((r: NotificationRule) => r.resource === "*" || r.resource === resource) : rules;
    },
    async update(id, updates, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
      await db
        .update(table)
        .set(toRow(updated))
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return updated;
    },
    async delete(id, scope) {
      const existing = await store.get(id, scope);
      if (!existing) return false;
      await db.delete(table).where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return true;
    },
  };
  return store;
}
