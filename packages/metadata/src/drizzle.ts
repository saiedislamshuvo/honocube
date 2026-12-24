/**
 * Drizzle-backed metadata stores (optional — import from
 * `@honocube/metadata/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the tables.
 *
 * Definitions: one shared table, same for all tenants (no tenant
 * column). Values: one store per resource, tenant-scoped,
 * bound to that resource's own `<resource>_metadatas` table — the
 * table is the resource scope, so there is no resource column.
 *
 * Values are shaped by the actual declared column: JSON fields are
 * native values in `jsonb`/`json` columns and JSON text in text
 * columns; `defaultValue` is JSON-encoded so its type round-trips
 * (number 5, string "5", boolean, object); `required` is a boolean
 * except plain-integer columns. Reads tolerate legacy rows.
 *
 * Uniqueness: one definition per (resource, name) and one values
 * row per (record, tenant), enforced by the shipped unique indexes.
 * Unstamped values rows use the `''` tenant sentinel (the column is
 * NOT NULL) so the unique index covers them too; they read back as
 * `tenantId: undefined`. A legacy definitions table that still has
 * a `tenant_id` column keeps working if the column has a default —
 * it is simply not mapped; drop it in your migration (see the
 * metadata guide).
 */

import { eq, and, or, isNull } from "drizzle-orm";
import type {
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
} from "@honocube/contracts";
import type { MetadataDefinitionStore, MetadataValueStore } from "./store.js";
import { assertNoDuplicateDefinition } from "./store.js";

/** Canonical definition fields the adapter maps onto your table. */
export type MetadataDefinitionField =
  | "id" | "resource" | "name" | "label" | "type" | "options"
  | "defaultValue" | "placeholder" | "description" | "required"
  | "position";

export const METADATA_DEFINITION_FIELDS: readonly MetadataDefinitionField[] = [
  "id", "resource", "name", "label", "type", "options",
  "defaultValue", "placeholder", "description", "required",
  "position",
];

export type DrizzleMetadataDefinitionStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MetadataDefinitionField>;

export function createDrizzleMetadataDefinitionStore<TDb = any, TTable = any>(
  options: DrizzleMetadataDefinitionStoreOptions<TDb, TTable>
): MetadataDefinitionStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<MetadataDefinitionField>({
    table,
    fields: METADATA_DEFINITION_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "metadata definition store",
  });
  const col = (field: MetadataDefinitionField) => mapper.column(field) as any;

  const toValues = (d: MetadataFieldDefinition) =>
    mapper.toDbValues({
      id: d.id,
      resource: d.resource,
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
    });

  const fromRow = (row: any): MetadataFieldDefinition => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      resource: r.resource as string,
      name: r.name as string,
      label: r.label as string,
      type: r.type as MetadataFieldDefinition["type"],
      options: parseJsonColumn(r.options),
      defaultValue: parseJsonColumn(r.defaultValue),
      placeholder: (r.placeholder as string | null) ?? undefined,
      description: (r.description as string | null) ?? undefined,
      required: parseBooleanColumn(r.required),
      position: (r.position as number | null) ?? undefined,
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
          eq(col("resource"), candidate.resource),
          eq(col("name"), candidate.name)
        )
      );
    assertNoDuplicateDefinition(rows.map(fromRow), candidate);
  };

  return {
    inTransaction(tx) {
      return createDrizzleMetadataDefinitionStore({
        ...options,
        db: typeof tx?.getDb === "function" ? tx.getDb() : tx,
      });
    },
    async list(resource) {
      // Resource equality in SQL; JS filter stays as backstop.
      let query = db.select().from(table).$dynamic();
      if (resource) query = query.where(eq(col("resource"), resource));
      const rows = await query;
      let items = rows.map(fromRow);
      if (resource) items = items.filter((d: MetadataFieldDefinition) => d.resource === resource);
      items.sort((a: MetadataFieldDefinition, b: MetadataFieldDefinition) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    async get(id) {
      return getRaw(id);
    },
    async create(definition) {
      const { tenantId: _legacyTenant, ...rest } = definition as any;
      const item: MetadataFieldDefinition = {
        ...rest,
        id: definition.id || `md_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
      const existing = await getRaw(item.id);
      await assertNoDuplicate(item);
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async update(id, updates) {
      const existing = await getRaw(id);
      if (!existing) return undefined;
      const { tenantId: _legacyTenant, ...rest } = updates as any;
      const updated = { ...existing, ...rest, id };
      await assertNoDuplicate(updated);
      await db.update(table).set(toValues(updated)).where(eq(col("id"), id));
      return updated;
    },
    async delete(id) {
      const existing = await getRaw(id);
      if (!existing) return false;
      await db.delete(table).where(eq(col("id"), id));
      return true;
    },
    async clear() {
      await db.delete(table);
    },
  };
}

/** Canonical value-row fields the adapter maps onto your metadatas table. */
export type MetadataValueField =
  | "id" | "recordId" | "tenantId" | "values" | "createdAt" | "updatedAt";

export const METADATA_VALUE_FIELDS: readonly MetadataValueField[] = [
  "id", "recordId", "tenantId", "values", "createdAt", "updatedAt",
];

export type DrizzleMetadataValueStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MetadataValueField> & {
    /** The resource this table belongs to, e.g. "purchase_orders". */
    resource: string;
  };

/**
 * Drizzle-backed {@link MetadataValueStore} for one resource's
 * `<resource>_metadatas` table. `set` upserts the single
 * (record, tenant) row; the unique index is the race backstop.
 */
export function createDrizzleMetadataValueStore<TDb = any, TTable = any>(
  options: DrizzleMetadataValueStoreOptions<TDb, TTable>
): MetadataValueStore {
  if (!options?.resource) {
    throw new Error(
      "createDrizzleMetadataValueStore: resource is required — a value store " +
        "belongs to exactly one resource (its metadatas table)."
    );
  }
  const { db, table, resource } = options as { db: any; table: any; resource: string };
  const mapper = createColumnMapper<MetadataValueField>({
    table,
    fields: METADATA_VALUE_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: `metadata value store for "${resource}"`,
  });
  const col = (field: MetadataValueField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  const fromRow = (row: any): MetadataRecord => {
    const r = mapper.fromDbRow(row);
    const tenantId = r.tenantId as string | null;
    return {
      resource,
      recordId: String(r.recordId),
      tenantId: tenantId ? tenantId : undefined,
      values: (parseJsonColumn(r.values) ?? {}) as MetadataValues,
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    };
  };

  const getRaw = async (scope: PluginTenantScope, recordId: string) => {
    const rows = await db
      .select()
      .from(table)
      .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]))
      .limit(1);
    const row = rows.length > 0 ? fromRow(rows[0]) : undefined;
    return row && tenantScopeMatches(scope, row.tenantId) ? row : undefined;
  };

  return {
    resource,
    inTransaction(tx) {
      // Same table/mapping, bound to the mutation transaction's db so
      // payload metadata commits or rolls back with the record.
      return createDrizzleMetadataValueStore({
        ...options,
        db: typeof tx?.getDb === "function" ? tx.getDb() : tx,
      });
    },
    enlistSetStatement(scope, recordId, values, tx) {
      // One upsert statement for the driver batch: insert, or update
      // values/updated_at on the gist's unique (record_id, tenant_id)
      // index (created_at and id of the existing row are kept).
      const batchDb = typeof tx?.getDb === "function" ? tx.getDb() : db;
      const now = Date.now();
      const tenantId = scope.mode === "system" ? "" : scope.tenantId;
      const insertValues = mapper.toDbValues({
        id: `mdv_${now}_${Math.random().toString(36).substring(2, 9)}`,
        recordId: typeof recordId === "string" ? recordId : String(recordId),
        tenantId,
        values: shapeJsonForColumn(col("values"), { ...values }),
        createdAt: now,
        updatedAt: now,
      });
      // A SQL parent-id expression must reach the statement as-is,
      // not stringified (batch create with a generated id).
      if (recordId !== null && typeof recordId === "object") {
        insertValues[mapper.property("recordId")] = recordId;
      }
      const updateValues = mapper.toDbValues({
        values: shapeJsonForColumn(col("values"), { ...values }),
        updatedAt: now,
      });
      const insert = batchDb.insert(table).values(insertValues);
      if (typeof insert.onDuplicateKeyUpdate === "function") {
        // MySQL (simulated/SQL-generation in tests; no live harness).
        return insert.onDuplicateKeyUpdate({ set: updateValues });
      }
      return insert.onConflictDoUpdate({
        target: [col("recordId"), col("tenantId")],
        set: updateValues,
      });
    },
    async get(scope, recordId) {
      return getRaw(scope, recordId);
    },
    async set(scope, recordId, values) {
      const tenantId = scope.mode === "system" ? undefined : scope.tenantId;
      const existing = await getRaw(scope, recordId);
      const now = Date.now();
      const record: MetadataRecord = {
        resource,
        recordId,
        tenantId: existing?.tenantId ?? tenantId,
        values: { ...values },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const canonical = {
        recordId,
        tenantId: record.tenantId ?? "",
        values: shapeJsonForColumn(col("values"), record.values),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      };
      if (existing) {
        await db
          .update(table)
          .set(mapper.toDbValues(canonical))
          .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]));
      } else {
        await db.insert(table).values(
          mapper.toDbValues({
            id: `mdv_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            ...canonical,
          })
        );
      }
      return record;
    },
    async delete(scope, recordId) {
      const existing = await getRaw(scope, recordId);
      if (!existing) return false;
      await db
        .delete(table)
        .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}
