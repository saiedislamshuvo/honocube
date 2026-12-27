import { useContext, useMemo } from "react";
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import type { Collection } from "../config/collection-types.js";
import type { RelationFieldConfig } from "../form/field-types.js";
import { collectionEndpoint } from "../config/contract.js";
import { AppContext } from "./provider.js";
import type { ApiClient } from "./api-client.js";

/**
 * Relation label resolution: a stored foreign key (`companyId: 3`)
 * displays as the target record's label ("Acme Corp"), never the raw
 * id, in table/detail/kanban/list views.
 *
 * Endpoint resolution, in order: the field's explicit `endpoint`,
 * the target collection declared in the app (matched by name), or a
 * sibling of the owning collection's endpoint (`/admin/opportunities`
 * + target `companies` -> `/admin/companies`). Labels come from one
 * list request per relation (limit 100) plus a detail request for
 * any id the page did not cover, cached briefly at module level and
 * by React Query in the hook. A failed lookup falls back to the raw
 * id — a label is presentation, never a reason to blank a cell.
 */

const standaloneQueryClient = new QueryClient();

/** fieldKey -> (stored value as string -> display label) */
export type RelationLabels = Record<string, Record<string, string>>;

export function relationEndpointFor(
  collection: Pick<Collection<any>, "name" | "endpoint">,
  field: Pick<RelationFieldConfig, "target" | "endpoint">,
  appCollections?: Array<Pick<Collection<any>, "name" | "endpoint">>
): string {
  if (field.endpoint) return field.endpoint.replace(/\/+$/, "");
  const target = appCollections?.find((c) => c.name === field.target);
  if (target) return collectionEndpoint(target as Collection<any>);
  const own = collectionEndpoint(collection as Collection<any>);
  const parent = own.slice(0, own.lastIndexOf("/"));
  return `${parent}/${field.target}`;
}

/** Display label for one target record. */
export function relationRecordLabel(
  record: Record<string, unknown> | null | undefined,
  field: Pick<RelationFieldConfig, "labelKey">,
  fallback: string
): string {
  if (!record || typeof record !== "object") return fallback;
  const candidates = [
    field.labelKey,
    "name",
    "title",
    "label",
    "number",
    "code",
  ].filter(Boolean) as string[];
  for (const key of candidates) {
    const value = record[key];
    if (value !== undefined && value !== null && value !== "") {
      return String(value);
    }
  }
  const first = record.firstName;
  const last = record.lastName;
  if (first || last) return [first, last].filter(Boolean).join(" ");
  return fallback;
}

interface CacheEntry {
  at: number;
  labels: Map<string, string>;
}
const labelCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60_000;

/** Test/refresh seam: drop cached relation labels. */
export function clearRelationLabelCache(): void {
  labelCache.clear();
}

async function fetchLabelsForEndpoint(
  client: ApiClient,
  endpoint: string,
  field: RelationFieldConfig,
  ids: string[]
): Promise<Map<string, string>> {
  const cacheKey = `${endpoint}|${field.labelKey ?? ""}|${field.valueKey ?? "id"}`;
  const cached = labelCache.get(cacheKey);
  const labels =
    cached && Date.now() - cached.at < CACHE_TTL_MS
      ? new Map(cached.labels)
      : new Map<string, string>();
  const missing = ids.filter((id) => !labels.has(id));
  if (missing.length === 0) return labels;

  const valueKey = field.valueKey || "id";
  try {
    const response: any = await client.get(endpoint, { limit: 100 });
    const rows: any[] = Array.isArray(response?.data) ? response.data : [];
    for (const row of rows) {
      const id = row?.[valueKey];
      if (id !== undefined && id !== null) {
        labels.set(String(id), relationRecordLabel(row, field, String(id)));
      }
    }
  } catch {
    // Fall through to per-id detail lookups.
  }

  const stillMissing = ids.filter((id) => !labels.has(id)).slice(0, 50);
  await Promise.all(
    stillMissing.map(async (id) => {
      try {
        const response: any = await client.get(
          `${endpoint}/${encodeURIComponent(id)}`
        );
        const record = response?.data ?? response;
        labels.set(id, relationRecordLabel(record, field, id));
      } catch {
        labels.set(id, id);
      }
    })
  );

  labelCache.set(cacheKey, { at: Date.now(), labels: new Map(labels) });
  return labels;
}

/**
 * Resolves labels for every relation field present in `records`.
 * Pure async core of `useRelationLabels`; exported for hosts that
 * render outside React Query.
 */
export async function resolveRelationLabels(
  client: ApiClient,
  collection: Collection<any>,
  records: Array<Record<string, unknown>>,
  appCollections?: Array<Pick<Collection<any>, "name" | "endpoint">>
): Promise<RelationLabels> {
  const out: RelationLabels = {};
  const jobs: Array<Promise<void>> = [];
  for (const key of collection.getFieldKeys() as string[]) {
    const field = collection.getField(key) as RelationFieldConfig | undefined;
    if (!field || field.type !== "relation" || !field.target) continue;
    const ids = [
      ...new Set(
        records
          .map((record) => record?.[key])
          .filter(
            (value) =>
              value !== undefined &&
              value !== null &&
              value !== "" &&
              typeof value !== "object"
          )
          .map(String)
      ),
    ];
    if (ids.length === 0) continue;
    const endpoint = relationEndpointFor(collection, field, appCollections);
    jobs.push(
      fetchLabelsForEndpoint(client, endpoint, field, ids).then((labels) => {
        out[key] = Object.fromEntries(
          ids.map((id) => [id, labels.get(id) ?? id])
        );
      })
    );
  }
  await Promise.all(jobs);
  return out;
}

/**
 * React hook: labels for the relation fields in `records`, resolved
 * through the app provider's client and collection registry. Safe
 * without a provider (returns no labels; cells show raw ids).
 */
export function useRelationLabels(
  collection: Collection<any>,
  records: Array<Record<string, unknown>>
): RelationLabels {
  const context = useContext(AppContext);
  // Provider-less rendering must not crash (query stays disabled).
  const queryClient = useContext(QueryClientContext) ?? standaloneQueryClient;
  const signature = useMemo(() => {
    const parts: string[] = [];
    for (const key of collection.getFieldKeys() as string[]) {
      const field = collection.getField(key);
      if (field?.type !== "relation") continue;
      const ids = [
        ...new Set(
          records
            .map((record) => record?.[key])
            .filter((value) => value !== undefined && value !== null && typeof value !== "object")
            .map(String)
        ),
      ].sort();
      if (ids.length > 0) parts.push(`${key}:${ids.join(",")}`);
    }
    return parts.join("|");
  }, [collection, records]);

  const query = useQuery({
    queryKey: ["honocube", "relation-labels", collection.name, signature],
    queryFn: () =>
      resolveRelationLabels(
        context!.client,
        collection,
        records,
        context!.app.collections
      ),
    enabled: Boolean(context) && signature.length > 0,
    staleTime: CACHE_TTL_MS,
  }, queryClient);
  return query.data ?? {};
}

/** Label lookup with raw-id fallback, for view rendering. */
export function relationLabel(
  labels: RelationLabels | undefined,
  fieldKey: string,
  value: unknown
): string | undefined {
  if (value === undefined || value === null || typeof value === "object") {
    return undefined;
  }
  return labels?.[fieldKey]?.[String(value)];
}
