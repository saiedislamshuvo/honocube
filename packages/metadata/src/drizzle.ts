/**
 * Drizzle-backed MetadataFieldDefStore (optional — import from
 * `@honocube/metadata/drizzle`).
 *
 * Bring your own table: copy the per-dialect gist from the
 * feature-tables guide into your schema/migration (or declare it with
 * the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the table.
 *
 * Values are shaped by the actual declared column: `options` is a
 * native value in `jsonb`/`json` columns and JSON text in text
 * columns; `defaultValue` is JSON-encoded so its type round-trips
 * (number 5, string "5", boolean, object) instead of the old
 * `String(value)` coercion; `required` is a boolean except
 * plain-integer columns. Reads tolerate legacy rows.
 *
 * Uniqueness: one definition per (collection, name, tenant), enforced
 * by the shipped unique index and pre-checked here for a clean
 * `MetadataFieldDuplicateError`. Unstamped definitions are stored with
 * the `''` tenant sentinel (the column is NOT NULL) so the unique
 * index covers them too; they read back as `tenantId: undefined`.
 */

import { eq, and, or, isNull } from "drizzle-orm";
import type {
  MetadataFieldDefinition,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
} from "@honocube/contracts";
import type { MetadataFieldDefStore } from "./store.js";
import { assertNoDuplicateDefinition } from "./store.js";

/** Canonical custom-field fields the adapter maps onto your table. */
export type MetadataFieldField =
  | "id" | "collection" | "name" | "label" | "type" | "options"
  | "defaultValue" | "placeholder" | "description" | "required"
  | "position" | "tenantId";

export const METADATA_FIELD_FIELDS: readonly MetadataFieldField[] = [
  "id", "collection", "name", "label", "type", "options",
  "defaultValue", "placeholder", "description", "required",
  "position", "tenantId",
];

export type DrizzleMetadataFieldDefStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MetadataFieldField>;

export function createDrizzleMetadataFieldDefStore<TDb = any, TTable = any>(
  options: DrizzleMetadataFieldDefStoreOptions<TDb, TTable>
): MetadataFieldDefStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<MetadataFieldField>({
    table,
    fields: METADATA_FIELD_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "metadata field definition store",
  });
  const col = (field: MetadataFieldField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  const toValues = (d: MetadataFieldDefinition) =>
    mapper.toDbValues({
      id: d.id,
      collection: d.collection,
      name: d.name,
      label: d.label,
      type: d.type,
      options: shapeJsonForColumn(col("options"), d.options ?? null),
      // JSON-encoded (shapeJsonForColumn): type-preserving, unlike
      // the legacy String(value). Null/absent both store SQL NULL.
      defaultValue:
        d.defaultValue === undefined
          ? null
          : shapeJsonForColumn(col("defaultValue"), d.defaultValue),
      placeholder: d.placeholder ?? null,
      description: d.description ?? null,
      required: shapeBooleanForColumn(col("required"), d.required ?? null),
      position: d.position ?? null,
      // '' sentinel for unstamped definitions (NOT NULL column).
      tenantId: d.tenantId ?? "",
    });

  const fromRow = (row: any): MetadataFieldDefinition => {
    const r = mapper.fromDbRow(row);
    const tenantId = r.tenantId as string | null;
    return {
      id: r.id as string,
      collection: r.collection as string,
      name: r.name as string,
      label: r.label as string,
      type: r.type as MetadataFieldDefinition["type"],
      options: parseJsonColumn(r.options),
      defaultValue: parseJsonColumn(r.defaultValue),
      placeholder: (r.placeholder as string | null) ?? undefined,
      description: (r.description as string | null) ?? undefined,
      required: parseBooleanColumn(r.required),
      position: (r.position as number | null) ?? undefined,
      tenantId: tenantId ? tenantId : undefined,
    };
  };

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  /** Clean duplicate error; the unique index is the race backstop. */
  const assertNoDuplicate = async (candidate: MetadataFieldDefinition) => {
    const rows = await db
      .select()
      .from(table)
      .where(
        and(
          eq(col("collection"), candidate.collection),
          eq(col("name"), candidate.name)
        )
      );
    assertNoDuplicateDefinition(rows.map(fromRow), candidate);
  };

  return {
    async list(scope, collection) {
      // Collection equality in SQL (perf B); JS filters stay as backstop.
      const conds: any[] = [tenantCond(scope)];
      if (collection) conds.push(eq(col("collection"), collection));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const rows = await query;
      let items = rows.map(fromRow).filter((d: MetadataFieldDefinition) =>
        tenantScopeMatches(scope, d.tenantId)
      );
      if (collection) items = items.filter((d: MetadataFieldDefinition) => d.collection === collection);
      items.sort((a: MetadataFieldDefinition, b: MetadataFieldDefinition) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    async get(id, scope) {
      const rows = await db
        .select()
        .from(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope)]))
        .limit(1);
      const item = rows.length > 0 ? fromRow(rows[0]) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async create(definition, scope) {
      const item: MetadataFieldDefinition = {
        ...definition,
        id: definition.id || `cf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
      const existing = await getRaw(item.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      await assertNoDuplicate(item);
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async update(id, updates, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
      await assertNoDuplicate(updated);
      await db
        .update(table)
        .set(toValues(updated))
        .where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return updated;
    },
    async delete(id, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      await db.delete(table).where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}
