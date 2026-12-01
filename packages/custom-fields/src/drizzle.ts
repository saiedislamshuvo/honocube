/**
 * Drizzle-backed CustomFieldDefStore (optional — import from
 * `@honocube/custom-fields/drizzle`). JSON options are stored as JSON strings
 * and parsed on read so the adapter behaves identically across dialects.
 */

import { eq } from "drizzle-orm";
import type { CustomFieldDefinition } from "@honocube/contracts";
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

  return {
    async list(collection, tenantId) {
      const rows = await db.select().from(table);
      let items = rows.map(fromRow);
      if (collection) items = items.filter((d: CustomFieldDefinition) => d.collection === collection);
      if (tenantId) items = items.filter((d: CustomFieldDefinition) => !d.tenantId || d.tenantId === tenantId);
      items.sort((a: CustomFieldDefinition, b: CustomFieldDefinition) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    async get(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return rows.length > 0 ? fromRow(rows[0]) : undefined;
    },
    async create(definition) {
      const item: CustomFieldDefinition = {
        ...definition,
        id: definition.id || `cf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
      await db.insert(table).values(toRow(item));
      return item;
    },
    async update(id, updates) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      if (rows.length === 0) return undefined;
      const updated = { ...fromRow(rows[0]), ...updates, id };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      if (rows.length === 0) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
    async clear() {
      await db.delete(table);
    },
  };
}
