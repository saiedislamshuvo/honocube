/**
 * MediaAssetStore — the persistence port for media asset metadata.
 * (RFC 0002 §3.1 — no schema is imposed; `./schema/*` defines the canonical
 * row shape. Binary storage itself is the kernel's `AppStorage` port.)
 */

export interface MediaAsset {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string;
  path?: string;
  checksum?: string;
  recordId?: string | number;
  collection?: string;
  tenantId?: string | number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MediaAssetStore {
  list(filter?: { collection?: string; recordId?: string | number; tenantId?: string | number }): MediaAsset[] | Promise<MediaAsset[]>;
  get(id: string): (MediaAsset | undefined) | Promise<MediaAsset | undefined>;
  create(asset: MediaAsset): MediaAsset | Promise<MediaAsset>;
  update(id: string, updates: Partial<MediaAsset>): (MediaAsset | undefined) | Promise<MediaAsset | undefined>;
  delete(id: string): boolean | Promise<boolean>;
  clear(): void | Promise<void>;
}

export function createMemoryMediaAssetStore(initial: MediaAsset[] = []): MediaAssetStore {
  const assets = new Map<string, MediaAsset>();
  for (const a of initial) assets.set(a.id, { ...a });

  return {
    list(filter) {
      let items = Array.from(assets.values());
      if (filter?.collection) items = items.filter((a) => a.collection === filter.collection);
      if (filter?.recordId !== undefined) items = items.filter((a) => String(a.recordId) === String(filter.recordId));
      if (filter?.tenantId !== undefined) items = items.filter((a) => String(a.tenantId) === String(filter.tenantId));
      return items;
    },
    get(id) {
      return assets.get(id);
    },
    create(asset) {
      const item: MediaAsset = {
        ...asset,
        id: asset.id || `med_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        createdAt: asset.createdAt || new Date().toISOString(),
      };
      assets.set(item.id, item);
      return item;
    },
    update(id, updates) {
      const existing = assets.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id, updatedAt: new Date().toISOString() };
      assets.set(id, updated);
      return updated;
    },
    delete(id) {
      return assets.delete(id);
    },
    clear() {
      assets.clear();
    },
  };
}
