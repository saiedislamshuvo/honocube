/**
 * Drizzle-backed notification stores (optional — import from
 * `@honocube/notifications/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the tables.
 *
 * Values are shaped by the actual declared column: JSON fields
 * (`data`, `conditions`, `audience`, `template`, `channels`) are native values in
 * `jsonb`/`json` columns and JSON text in text columns; booleans are
 * booleans except plain-integer columns; `createdAt` is epoch
 * milliseconds (`bigint` mode-number on PostgreSQL/MySQL — a 32-bit
 * integer would overflow). Reads tolerate legacy rows (JSON stored
 * as a string in a native JSON column, 0/1 booleans, epoch text).
 */

import { desc, eq, and, or, isNull, sql } from "drizzle-orm";
import type {
  InAppNotification,
  NotificationRule,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  PluginTenantConflictError,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeEpochMsForColumn,
  parseEpochMsColumn,
} from "@honocube/contracts";
import type { NotificationStore } from "./engine.js";
import type { NotificationRuleStore } from "./rule-store.js";

/** Canonical notification fields the adapter maps onto your table. */
export type NotificationField =
  | "id" | "recipientId" | "ruleId" | "title" | "body" | "severity" | "resource"
  | "recordId" | "data" | "read" | "createdAt" | "tenantId";

export const NOTIFICATION_FIELDS: readonly NotificationField[] = [
  "id", "recipientId", "ruleId", "title", "body", "severity", "resource",
  "recordId", "data", "read", "createdAt", "tenantId",
];

export type DrizzleNotificationStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, NotificationField>;

/** Canonical notification-rule fields the adapter maps onto your table. */
export type NotificationRuleField =
  | "id" | "name" | "description" | "enabled" | "resource" | "event"
  | "conditions" | "matchAll" | "audience" | "template" | "channels" | "tenantId";

export const NOTIFICATION_RULE_FIELDS: readonly NotificationRuleField[] = [
  "id", "name", "description", "enabled", "resource", "event",
  "conditions", "matchAll", "audience", "template", "channels", "tenantId",
];

export type DrizzleNotificationRuleStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, NotificationRuleField>;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleNotificationStore<TDb = any, TTable = any>(
  options: DrizzleNotificationStoreOptions<TDb, TTable>
): NotificationStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<NotificationField>({
    table,
    fields: NOTIFICATION_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "notification store",
  });
  const col = (field: NotificationField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });
  // Own-inbox predicate: every inbox query carries it in SQL, with the
  // JS recipient check below as backstop.
  const recipientCond = (recipientId: string) => {
    if (typeof recipientId !== "string" || recipientId.trim() === "") {
      throw new Error("notification recipientId is required — notifications are per-user");
    }
    return eq(col("recipientId"), recipientId);
  };

  const toValues = (n: InAppNotification) =>
    mapper.toDbValues({
      id: n.id,
      recipientId: n.recipientId,
      ruleId: n.ruleId ?? null,
      title: n.title,
      body: n.body,
      severity: n.severity,
      resource: n.resource ?? null,
      recordId: n.recordId == null ? null : String(n.recordId),
      data: shapeJsonForColumn(col("data"), n.data ?? null),
      read: shapeBooleanForColumn(col("read"), n.read),
      createdAt: shapeEpochMsForColumn(col("createdAt"), n.createdAt),
      tenantId: n.tenantId ?? null,
    });
  const fromRow = (row: any): InAppNotification => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      recipientId: r.recipientId as string,
      ruleId: (r.ruleId as string | null) ?? undefined,
      title: r.title as string,
      body: r.body as string,
      severity: r.severity as InAppNotification["severity"],
      resource: (r.resource as string | null) ?? undefined,
      recordId: (r.recordId as string | null) ?? undefined,
      data: parseJsonColumn(r.data),
      read: parseBooleanColumn(r.read) ?? false,
      createdAt: parseEpochMsColumn(r.createdAt) as number,
      tenantId: (r.tenantId as string | null) ?? undefined,
    };
  };
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: NotificationStore = {
    async add(n) {
      recipientCond(n.recipientId);
      const existing = await getRaw(n.id);
      if (
        existing &&
        (existing.tenantId !== n.tenantId || existing.recipientId !== n.recipientId)
      ) {
        throw new PluginTenantConflictError();
      }
      if (existing) await db.update(table).set(toValues(n)).where(eq(col("id"), n.id));
      else await db.insert(table).values(toValues(n));
      return n;
    },
    async list(scope, recipientId, filter = {}) {
      // read + limit in SQL (perf B): a limit=50 inbox page no longer
      // transfers the tenant's whole notification history. JS filters
      // below stay as the tenant/read backstop.
      const conds: any[] = [tenantCond(scope), recipientCond(recipientId)];
      if (filter.read !== undefined)
        conds.push(eq(col("read"), shapeBooleanForColumn(col("read"), filter.read)));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      query = query.orderBy(desc(col("createdAt")));
      if (filter.limit && filter.limit > 0) query = query.limit(filter.limit);
      let rows = (await query).map(fromRow).filter(
        (n: InAppNotification) =>
          n.recipientId === recipientId && tenantScopeMatches(scope, n.tenantId)
      );
      if (filter.read !== undefined) rows = rows.filter((n: InAppNotification) => n.read === filter.read);
      return filter.limit && filter.limit > 0 ? rows.slice(0, filter.limit) : rows;
    },
    async count(scope, recipientId, filter = {}) {
      // count(*) in SQL (perf B) — the unread badge must not transfer
      // every unread row just to measure its length.
      const conds: any[] = [tenantCond(scope), recipientCond(recipientId)];
      if (filter.read !== undefined)
        conds.push(eq(col("read"), shapeBooleanForColumn(col("read"), filter.read)));
      let query = db.select({ value: sql`count(*)` }).from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const [row] = await query;
      return Number(row?.value ?? 0);
    },
    async get(id, scope, recipientId) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope), recipientCond(recipientId)]))
        .limit(1);
      const item = row ? fromRow(row) : undefined;
      return item && item.recipientId === recipientId && tenantScopeMatches(scope, item.tenantId)
        ? item
        : undefined;
    },
    async markAsRead(id, scope, recipientId) {
      const existing = await store.get(id, scope, recipientId);
      if (!existing) return false;
      await db
        .update(table)
        .set(mapper.toDbValues({ read: shapeBooleanForColumn(col("read"), true) }))
        .where(andAll([eq(col("id"), id), tenantCond(scope), recipientCond(recipientId)]));
      return true;
    },
    async markAllAsRead(scope, recipientId) {
      // One UPDATE (perf B), not list + per-row get/update. The tenant
      // predicate is in the WHERE, so only the caller's unread rows
      // change; the count comes from RETURNING where the dialect has
      // it (SQLite/Postgres) or the driver result packet (MySQL).
      const cond = andAll([
        tenantCond(scope),
        recipientCond(recipientId),
        eq(col("read"), shapeBooleanForColumn(col("read"), false)),
      ]);
      let query = db
        .update(table)
        .set(mapper.toDbValues({ read: shapeBooleanForColumn(col("read"), true) }))
        .$dynamic();
      if (cond) query = query.where(cond);
      if (typeof query.returning === "function") {
        const rows = await query.returning({ id: col("id") });
        return rows.length;
      }
      const raw: any = await query;
      // Drizzle/mysql2 resolves writes to a [ResultSetHeader, fields]
      // tuple, so the packet is raw[0], not raw (live-MySQL verified:
      // reading raw.affectedRows reported 0 for a landed update).
      const packet =
        Array.isArray(raw) &&
        raw[0] !== null &&
        typeof raw[0] === "object" &&
        "affectedRows" in raw[0]
          ? raw[0]
          : raw;
      const changed = Number(
        packet?.affectedRows ?? packet?.rowsAffected ?? packet?.rowCount ?? packet?.changes ?? packet?.meta?.changes ?? 0
      );
      return Number.isFinite(changed) ? changed : 0;
    },
    async delete(id, scope, recipientId) {
      const existing = await store.get(id, scope, recipientId);
      if (!existing) return false;
      await db
        .delete(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope), recipientCond(recipientId)]));
      return true;
    },
    async clear(scope, recipientId) {
      const cond = andAll([tenantCond(scope), recipientCond(recipientId)]);
      if (cond) await db.delete(table).where(cond);
    },
  };
  return store;
}

export function createDrizzleNotificationRuleStore<TDb = any, TTable = any>(
  options: DrizzleNotificationRuleStoreOptions<TDb, TTable>
): NotificationRuleStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<NotificationRuleField>({
    table,
    fields: NOTIFICATION_RULE_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "notification rule store",
  });
  const col = (field: NotificationRuleField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });

  const toValues = (r: NotificationRule) =>
    mapper.toDbValues({
      id: r.id,
      name: r.name,
      description: r.description ?? null,
      enabled: shapeBooleanForColumn(col("enabled"), r.enabled),
      resource: r.resource,
      event: r.event ?? null,
      conditions: shapeJsonForColumn(col("conditions"), r.conditions ?? null),
      matchAll: shapeBooleanForColumn(col("matchAll"), r.matchAll ?? null),
      audience: shapeJsonForColumn(col("audience"), r.audience),
      template: shapeJsonForColumn(col("template"), r.template),
      channels: shapeJsonForColumn(col("channels"), r.channels),
      tenantId: r.tenantId ?? null,
    });
  const fromRow = (row: any): NotificationRule => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      name: r.name as string,
      description: (r.description as string | null) ?? undefined,
      enabled: parseBooleanColumn(r.enabled) ?? false,
      resource: r.resource as string,
      event: (r.event as string | null) ?? undefined,
      conditions: parseJsonColumn(r.conditions),
      matchAll: parseBooleanColumn(r.matchAll),
      audience: parseJsonColumn(r.audience),
      template: parseJsonColumn(r.template),
      channels: parseJsonColumn(r.channels),
      tenantId: (r.tenantId as string | null) ?? undefined,
    };
  };
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: NotificationRuleStore = {
    async add(rule, scope) {
      const existing = await getRaw(rule.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), rule.tenantId, scope);
      if (existing) await db.update(table).set(toValues(rule)).where(eq(col("id"), rule.id));
      else await db.insert(table).values(toValues(rule));
      return rule;
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope)]))
        .limit(1);
      const rule = row ? fromRow(row) : undefined;
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    async list(scope, resource) {
      // Resource predicate in SQL (perf B), JS filters as backstop.
      const conds: any[] = [tenantCond(scope)];
      if (resource && resource !== "*") {
        conds.push(or(eq(col("resource"), "*"), eq(col("resource"), resource)));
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
        .set(toValues(updated))
        .where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return updated;
    },
    async delete(id, scope) {
      const existing = await store.get(id, scope);
      if (!existing) return false;
      await db.delete(table).where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return true;
    },
  };
  return store;
}
