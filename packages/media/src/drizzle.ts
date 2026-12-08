import { eq } from "drizzle-orm";
import type { MediaAsset, MediaAssetStore } from "./store.js";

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
  const store: MediaAssetStore = {
    async list(filter) {
      let items = (await db.select().from(table)).map(fromRow);
      if (filter?.collection) items = items.filter((a: MediaAsset) => a.collection === filter.collection);
      if (filter?.recordId !== undefined) items = items.filter((a: MediaAsset) => String(a.recordId) === String(filter.recordId));
      if (filter?.tenantId !== undefined) items = items.filter((a: MediaAsset) => String(a.tenantId) === String(filter.tenantId));
      return items;
    },
    async get(id) {
      const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async create(asset) {
      const item = {
        ...asset,
        id: asset.id || `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: asset.createdAt || new Date().toISOString(),
      };
      await db.insert(table).values(toRow(item));
      return item;
    },
    async update(id, updates) {
      const existing = await store.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id, updatedAt: new Date().toISOString() };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      if (!(await store.get(id))) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
    async clear() { await db.delete(table); },
  };
  return store;
}
