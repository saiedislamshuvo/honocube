import { eq, and, or, isNull } from "drizzle-orm";
import type { PluginTenantScope } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";
import type { MediaAsset, MediaAssetStore } from "./store.js";
import { assertSafeMediaUrl } from "./store.js";

const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;
const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleMediaAssetStore(options: { db: any; table: any }): MediaAssetStore {
  const { db, table } = options;
  const toRow = (asset: MediaAsset) => ({
    id: asset.id,
    filename: asset.filename,
    mimeType: asset.mimeType,
    size: asset.size,
    url: asset.url,
    path: asset.path ?? null,
    checksum: asset.checksum ?? null,
    recordId: asset.recordId == null ? null : String(asset.recordId),
    collection: asset.collection ?? null,
    tenantId: asset.tenantId == null ? null : String(asset.tenantId),
    createdAt: asset.createdAt ?? null,
    updatedAt: asset.updatedAt ?? null,
  });
  const fromRow = (row: any): MediaAsset => ({
    id: row.id,
    filename: row.filename,
    mimeType: row.mimeType,
    size: Number(row.size),
    url: row.url,
    path: row.path ?? undefined,
    checksum: row.checksum ?? undefined,
    recordId: row.recordId ?? undefined,
    collection: row.collection ?? undefined,
    tenantId: row.tenantId ?? undefined,
    createdAt: row.createdAt ?? undefined,
    updatedAt: row.updatedAt ?? undefined,
  });
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: MediaAssetStore = {
    async list(scope, filter) {
      // Collection/recordId equality in SQL (perf B); record_id is stored
      // as text, so compare the string form. JS filters stay as backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (filter?.collection) conds.push(eq(table.collection, filter.collection));
      if (filter?.recordId !== undefined) conds.push(eq(table.recordId, String(filter.recordId)));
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
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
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
      if (existing) await db.update(table).set(toRow(item)).where(eq(table.id, item.id));
      else await db.insert(table).values(toRow(item));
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
        .set(toRow(updated))
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return updated;
    },
    async delete(id, scope) {
      if (!(await store.get(id, scope))) return false;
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
