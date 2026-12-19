/**
 * Drizzle-backed CustomFieldDefStore (optional — import from
 * `@honocube/custom-fields/drizzle`). JSON options are stored as JSON strings
 * and parsed on read so the adapter behaves identically across dialects.
 */

import { eq, and, or, isNull } from "drizzle-orm";
import type { CustomFieldDefinition, PluginTenantScope } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;
const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};
import type { CustomFieldDefStore } from "./store.js";

function de(value: unknown): any {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

export function createDrizzleCustomFieldDefStore(options: {
  db: any;
  table: any;
}): CustomFieldDefStore {
  const { db, table } = options;

  const toRow = (d: CustomFieldDefinition) => ({
    id: d.id,
    collection: d.collection,
    name: d.name,
    label: d.label,
    type: d.type,
    options: d.options ? JSON.stringify(d.options) : null,
    defaultValue: d.defaultValue === undefined ? null : String(d.defaultValue),
    placeholder: d.placeholder ?? null,
    description: d.description ?? null,
    required: d.required ?? null,
    position: d.position ?? null,
    tenantId: d.tenantId ?? null,
  });

  const fromRow = (r: any): CustomFieldDefinition => ({
    id: r.id,
    collection: r.collection,
    name: r.name,
    label: r.label,
    type: r.type,
    options: de(r.options),
    defaultValue: de(r.defaultValue),
    placeholder: r.placeholder ?? undefined,
    description: r.description ?? undefined,
    required: r.required ?? undefined,
    position: r.position ?? undefined,
    tenantId: r.tenantId ?? undefined,
  });

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };
  return {
    async list(scope, collection) {
      // Collection equality in SQL (perf B); JS filters stay as backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (collection) conds.push(eq(table.collection, collection));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const rows = await query;
      let items = rows.map(fromRow).filter((d: CustomFieldDefinition) =>
        tenantScopeMatches(scope, d.tenantId)
      );
      if (collection) items = items.filter((d: CustomFieldDefinition) => d.collection === collection);
      items.sort((a: CustomFieldDefinition, b: CustomFieldDefinition) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    async get(id, scope) {
      const rows = await db
        .select()
        .from(table)
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
        .limit(1);
      const item = rows.length > 0 ? fromRow(rows[0]) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async create(definition, scope) {
      const item: CustomFieldDefinition = {
        ...definition,
        id: definition.id || `cf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
      const existing = await getRaw(item.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      if (existing) await db.update(table).set(toRow(item)).where(eq(table.id, item.id));
      else await db.insert(table).values(toRow(item));
      return item;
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
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      await db.delete(table).where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope, table.tenantId);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}
