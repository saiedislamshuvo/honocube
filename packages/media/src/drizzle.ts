/**
 * Drizzle-backed MediaAssetStore (optional — import from
 * `@honocube/media/drizzle`).
 *
 * Bring your own table: copy the per-dialect gist from the
 * feature-tables guide into your schema/migration (or declare it
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the table.
 *
 * `size` is a byte count (`bigint` mode-number on PostgreSQL/MySQL —
 * files pass 2 GiB); `createdAt`/`updatedAt` are canonical ISO
 * strings shaped per column (`timestamptz`/`timestamp`/text).
 * Attachments are not a separate table: `collection`/`recordId`
 * carry the record link.
 */

import { eq, and, or, isNull } from "drizzle-orm";
import type { PluginTenantScope, TableAdapterOptions } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  createColumnMapper,
  shapeTimestampForColumn,
  parseTimestampColumn,
} from "@honocube/contracts";
import type { MediaAsset, MediaAssetStore } from "./store.js";
import { assertSafeMediaUrl } from "./store.js";

/** Canonical media-asset fields the adapter maps onto your table. */
export type MediaAssetField =
  | "id" | "filename" | "mimeType" | "size" | "url" | "path" | "storageKey" | "isPrivate" | "checksum"
  | "recordId" | "collection" | "tenantId" | "createdAt" | "updatedAt";

export const MEDIA_ASSET_FIELDS: readonly MediaAssetField[] = [
  "id", "filename", "mimeType", "size", "url", "path", "storageKey", "isPrivate", "checksum",
  "recordId", "collection", "tenantId", "createdAt", "updatedAt",
];

export type DrizzleMediaAssetStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MediaAssetField>;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleMediaAssetStore<TDb = any, TTable = any>(
  options: DrizzleMediaAssetStoreOptions<TDb, TTable>
): MediaAssetStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<MediaAssetField>({
    table,
    fields: MEDIA_ASSET_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    // Upload columns: legacy tables without them keep working for
    // URL-registered assets; uploads need the columns (gist).
    optionalFields: ["storageKey", "isPrivate"],
    owner: "media asset store",
  });
  const col = (field: MediaAssetField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });

  const toValues = (asset: MediaAsset) =>
    mapper.toDbValues({
      id: asset.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      size: Number(asset.size),
      url: asset.url,
      path: asset.path ?? null,
      storageKey: asset.storageKey ?? null,
      isPrivate: asset.isPrivate ?? false,
      checksum: asset.checksum ?? null,
      recordId: asset.recordId == null ? null : String(asset.recordId),
      collection: asset.collection ?? null,
      tenantId: asset.tenantId == null ? null : String(asset.tenantId),
      createdAt: shapeTimestampForColumn(col("createdAt"), asset.createdAt ?? null),
      updatedAt: shapeTimestampForColumn(col("updatedAt"), asset.updatedAt ?? null),
    });
  const fromRow = (row: any): MediaAsset => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      filename: r.filename as string,
      mimeType: r.mimeType as string,
      size: Number(r.size),
      url: r.url as string,
      path: (r.path as string | null) ?? undefined,
      storageKey: (r.storageKey as string | null) ?? undefined,
      isPrivate: Boolean(r.isPrivate),
      checksum: (r.checksum as string | null) ?? undefined,
      recordId: (r.recordId as string | null) ?? undefined,
      collection: (r.collection as string | null) ?? undefined,
      tenantId: (r.tenantId as string | null) ?? undefined,
      createdAt: parseTimestampColumn(r.createdAt),
      updatedAt: parseTimestampColumn(r.updatedAt),
    };
  };
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: MediaAssetStore = {
    async list(scope, filter) {
      // Collection/recordId equality in SQL (perf B); record_id is stored
      // as text, so compare the string form. JS filters stay as backstop.
      const conds: any[] = [tenantCond(scope)];
      if (filter?.collection) conds.push(eq(col("collection"), filter.collection));
      if (filter?.recordId !== undefined) conds.push(eq(col("recordId"), String(filter.recordId)));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      let items = (await query).map(fromRow).filter((a: MediaAsset) =>
        tenantScopeMatches(scope, a.tenantId)
      );
      if (filter?.collection) items = items.filter((a: MediaAsset) => a.collection === filter.collection);
      if (filter?.recordId !== undefined) items = items.filter((a: MediaAsset) => String(a.recordId) === String(filter.recordId));
      return items;
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope)]))
        .limit(1);
      const item = row ? fromRow(row) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async create(asset, scope) {
      assertSafeMediaUrl(asset.url);
      const item = {
        ...asset,
        id: asset.id || `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: asset.createdAt || new Date().toISOString(),
      };
      const existing = await getRaw(item.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async update(id, updates, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      if (updates.url !== undefined) assertSafeMediaUrl(updates.url);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId, updatedAt: new Date().toISOString() };
      await db
        .update(table)
        .set(toValues(updated))
        .where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return updated;
    },
    async delete(id, scope) {
      if (!(await store.get(id, scope))) return false;
      await db.delete(table).where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
  return store;
}
