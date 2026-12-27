/**
 * Saved named views: a named snapshot of a table's search, filters,
 * sort, and column visibility. Two sources, one shape:
 *
 * - Config-declared views (`table.savedViews` on the collection) —
 *   shipped by the developer, read-only in the UI.
 * - User-saved views — persisted through a storage adapter. The
 *   default adapter is localStorage (per browser); a host can pass
 *   its own adapter (e.g. backed by an API) via the toolbar props.
 *   There is deliberately no kernel table for views: sharing views
 *   across users is an application concern, not builder kernel.
 */
export interface SavedView {
  id: string;
  name: string;
  /** Wire filter map, operator suffixes included (`amount__gte`). */
  filters?: Record<string, string>;
  search?: string;
  /** Sort string: `field`, `-field`, or `field:desc`. */
  sort?: string;
  /** Column visibility map (false = hidden). */
  columns?: Record<string, boolean>;
  /** Config-declared views are not deletable from the UI. */
  source?: "config" | "user";
}

export interface SavedViewStorage {
  load: (collectionName: string) => SavedView[];
  save: (collectionName: string, views: SavedView[]) => void;
}

const storageKey = (collectionName: string) =>
  `honocube:saved-views:${collectionName}`;

/** localStorage adapter; a no-op outside the browser. */
export const localStorageSavedViews: SavedViewStorage = {
  load(collectionName) {
    try {
      if (typeof localStorage === "undefined") return [];
      const raw = localStorage.getItem(storageKey(collectionName));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter(
            (view) => view && typeof view.name === "string" && typeof view.id === "string"
          )
        : [];
    } catch {
      return [];
    }
  },
  save(collectionName, views) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(storageKey(collectionName), JSON.stringify(views));
    } catch {
      // Quota/private-mode failures keep the in-memory list working.
    }
  },
};

export function newSavedViewId(): string {
  return `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
