/**
 * MediaAssetStore — the persistence port for media asset metadata.
 * (RFC 0002 §3.1 — no schema is imposed; `./schema/*` defines the canonical
 * row shape. Binary storage itself is the kernel's `AppStorage` port.)
 *
 * Tenant isolation (C4): every operation takes an explicit tenant scope;
 * another tenant's asset reads as absent and cross-tenant id reuse
 * throws 409. Asset URLs with script-bearing schemes are rejected.
 */

import type { PluginTenantScope } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import {
  tenantScopeMatches,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

/** Error for a media URL whose scheme can execute script when rendered. */
export class MediaUrlError extends Error {
  readonly status = 400;
  readonly code = "MEDIA_URL_FORBIDDEN";
  constructor(url: string) {
    super(`Media URL scheme is not allowed: ${url.slice(0, 64)}`);
    this.name = "MediaUrlError";
  }
}

/**
 * Rejects script-bearing media URLs (stored XSS, C4): `javascript:`,
 * `vbscript:`, `data:text/html`, `data:application/xhtml+xml` —
 * including case/whitespace/control-character obfuscation browsers
 * tolerate (` java\tscript:`). Relative URLs and http(s)/blob/data
 * image URLs pass.
 */
export function assertSafeMediaUrl(url: string): void {
  const normalized = String(url ?? "")
    // eslint-disable-next-line no-control-regex -- stripping C0/DEL obfuscation is the point
    .replace(/[\u0000-\u0020\u007f]/g, "")
    .toLowerCase();
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html") ||
    normalized.startsWith("data:application/xhtml+xml")
  ) {
    throw new MediaUrlError(url);
  }
}

export interface MediaAsset {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string;
  path?: string;
  /** Object key in the storage adapter (tenant-prefixed). */
  storageKey?: string;
  /** Private assets download through a signed URL, never a public one. */
  isPrivate?: boolean;
  checksum?: string;
  recordId?: string | number;
  collection?: string;
  tenantId?: string | number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MediaAssetStore {
  list(scope: PluginTenantScope, filter?: { collection?: string; recordId?: string | number }): MediaAsset[] | Promise<MediaAsset[]>;
  get(id: string, scope: PluginTenantScope): (MediaAsset | undefined) | Promise<MediaAsset | undefined>;
  create(asset: MediaAsset, scope?: PluginTenantScope): MediaAsset | Promise<MediaAsset>;
  update(id: string, updates: Partial<MediaAsset>, scope: PluginTenantScope): (MediaAsset | undefined) | Promise<MediaAsset | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
}

export function createMemoryMediaAssetStore(initial: MediaAsset[] = []): MediaAssetStore {
  const assets = new Map<string, MediaAsset>();
  for (const a of initial) assets.set(a.id, { ...a });

  return tagMemoryStore({
    list(scope, filter) {
      let items = Array.from(assets.values()).filter((a) =>
        tenantScopeMatches(scope, a.tenantId)
      );
      if (filter?.collection) items = items.filter((a) => a.collection === filter.collection);
      if (filter?.recordId !== undefined) items = items.filter((a) => String(a.recordId) === String(filter.recordId));
      return items;
    },
    get(id, scope) {
      const item = assets.get(id);
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    create(asset, scope) {
      assertSafeMediaUrl(asset.url);
      const item: MediaAsset = {
        ...asset,
        id: asset.id || `med_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        createdAt: asset.createdAt || new Date().toISOString(),
      };
      const existing = assets.get(item.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      assets.set(item.id, item);
      return item;
    },
    update(id, updates, scope) {
      const existing = assets.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      if (updates.url !== undefined) assertSafeMediaUrl(updates.url);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId, updatedAt: new Date().toISOString() };
      assets.set(id, updated);
      return updated;
    },
    delete(id, scope) {
      const existing = assets.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      return assets.delete(id);
    },
    clear(scope) {
      for (const [id, asset] of assets) {
        if (tenantScopeMatches(scope, asset.tenantId)) assets.delete(id);
      }
    },
  }, "media.store");
}
