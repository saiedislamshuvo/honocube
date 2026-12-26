import type { ApiClient, ApiResponse, QueryParams } from "./api-client.js";
import type { Collection, InferRecord } from "../config/collection-types.js";
import type { AuditEntry } from "@honocube/contracts";
import type {
  MetadataFieldDefinition,
  MetadataValues,
} from "../metadata/runtime.js";
import {
  assertMethodMounted,
  collectionEndpoint,
  writePayload,
} from "../config/contract.js";

/**
 * The binding layer: one typed operation per backend route, driven by
 * the collection definition (endpoint, mounted methods, kernel fields,
 * metadata opt-in). List/form/detail hooks and views go through here
 * so the wire contract — paths, verbs, payload shapes, opt-in gating —
 * exists exactly once.
 *
 * Gating is mount-only: an unmounted opt-in method throws before any
 * request (a programming error, not a server round-trip). Permission
 * grants are presentation (`methodPresentation`); a denied-but-shown
 * operation still sends and the server's 403 is the answer.
 */

export interface ListParams extends QueryParams {
  /** Trash view: only soft-deleted rows (restore permission required). */
  trashed?: boolean;
  /** Opt out of the COUNT behind meta.total (`?total=false`). */
  total?: boolean;
}

export interface AggregateParams {
  metrics?: string[];
  groupBy?: string;
  q?: string;
  filters?: Record<string, unknown>;
  timeframe?: string;
  from?: string;
  to?: string;
  [key: string]: unknown;
}

export interface WriteOptions {
  headers?: Record<string, string>;
  /** OCC expected version, sent as If-Match. */
  ifMatch?: string | number;
  expectedVersion?: string | number;
}

export interface ResourceBinding<TCollection extends Collection<any>> {
  readonly collection: TCollection;
  readonly endpoint: string;
  list: (params?: ListParams) => Promise<ApiResponse<InferRecord<TCollection>[]>>;
  detail: (
    id: string | number,
    options?: { trashed?: boolean }
  ) => Promise<ApiResponse<InferRecord<TCollection>>>;
  create: (
    data: Partial<InferRecord<TCollection>>
  ) => Promise<ApiResponse<InferRecord<TCollection>>>;
  update: (
    id: string | number,
    data: Partial<InferRecord<TCollection>>,
    options?: WriteOptions
  ) => Promise<ApiResponse<InferRecord<TCollection>>>;
  remove: (
    id: string | number,
    options?: WriteOptions
  ) => Promise<ApiResponse<unknown>>;
  restore: (
    id: string | number
  ) => Promise<ApiResponse<InferRecord<TCollection>>>;
  transition: (
    id: string | number,
    action: string,
    options?: { reason?: string; expectedState?: string; expectedVersion?: string | number }
  ) => Promise<ApiResponse<InferRecord<TCollection>>>;
  batchCreate: (
    items: Array<Partial<InferRecord<TCollection>>>
  ) => Promise<ApiResponse<InferRecord<TCollection>[]>>;
  batchUpdate: (
    idsOrItems:
      | Array<string | number>
      | Array<{ id: string | number; data: Partial<InferRecord<TCollection>> }>,
    data?: Partial<InferRecord<TCollection>>
  ) => Promise<ApiResponse<InferRecord<TCollection>[]>>;
  batchDelete: (ids: Array<string | number>) => Promise<ApiResponse<unknown>>;
  batchTransition: (
    ids: Array<string | number>,
    action: string,
    options?: { reason?: string }
  ) => Promise<ApiResponse<InferRecord<TCollection>[]>>;
  aggregate: (
    params?: AggregateParams
  ) => Promise<ApiResponse<Array<Record<string, unknown>>>>;
  importRows: (
    rows: Array<Record<string, unknown>>,
    options?: { dryRun?: boolean; mode?: "upsert" | "create-only" | "update-only" }
  ) => Promise<ApiResponse<unknown>>;
  /** Audit plugin: this record's trail (newest first, server order). */
  auditTrail: (
    recordId: string | number,
    options?: { limit?: number }
  ) => Promise<AuditEntry[]>;
  /** Audit plugin: filtered entries for this collection. */
  auditList: (filter?: {
    recordId?: string | number;
    action?: string;
    actorId?: string | number;
    limit?: number;
  }) => Promise<AuditEntry[]>;
  /** Metadata plugin: runtime field definitions for this resource. */
  metadataDefinitions: () => Promise<MetadataFieldDefinition[]>;
  /** Metadata plugin: effective values for one record. */
  metadataValues: (recordId: string | number) => Promise<MetadataValues>;
  /** Metadata plugin: effective values for a page of records, by id. */
  metadataValuesMany: (
    recordIds: Array<string | number>
  ) => Promise<Record<string, MetadataValues>>;
  createMetadataDefinition: (
    definition: MetadataFieldDefinition
  ) => Promise<MetadataFieldDefinition>;
  updateMetadataDefinition: (
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ) => Promise<MetadataFieldDefinition>;
  deleteMetadataDefinition: (id: string) => Promise<boolean>;
}

function ifMatchHeaders(options?: WriteOptions): Record<string, string> | undefined {
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  const ifMatch = options?.ifMatch;
  if (ifMatch !== undefined && ifMatch !== null) {
    headers["If-Match"] =
      typeof ifMatch === "string" && (ifMatch.startsWith("W/") || ifMatch.startsWith('"'))
        ? ifMatch
        : `W/"${ifMatch}"`;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * The record a write returns does not carry metadata values back (they
 * persist through the metadata store, not a column). Merge the values
 * just submitted into the returned record so the UI shows what it
 * saved instead of blanking the fields until the next fetch.
 */
function withSubmittedMetadata<T>(
  response: ApiResponse<T>,
  payload: Record<string, any>
): ApiResponse<T> {
  const metadata = payload?.metadata;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !response?.data ||
    typeof response.data !== "object" ||
    Array.isArray(response.data)
  ) {
    return response;
  }
  const data: any = response.data;
  const merged = { ...(data.metadata ?? {}) };
  for (const [key, value] of Object.entries(metadata)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return { ...response, data: { ...data, metadata: merged, ...merged } };
}

export function createResourceBinding<TCollection extends Collection<any>>(
  collection: TCollection,
  client: ApiClient
): ResourceBinding<TCollection> {
  const endpoint = collectionEndpoint(collection);
  const auditBase = (collection.auditEndpoint || "/audit-logs").replace(/\/+$/, "");
  const metadataBase = (collection.metadataEndpoint || "/metadata").replace(/\/+$/, "");
  const recordPath = (id: string | number) =>
    `${endpoint}/${encodeURIComponent(String(id))}`;

  const assertMetadata = () => {
    if (!collection.metadata) {
      throw new Error(
        `Collection '${collection.name}' does not mirror metadata: true; ` +
          `metadata definitions/values exist only on metadata-enabled resources.`
      );
    }
  };

  return {
    collection,
    endpoint,

    async list(params = {}) {
      assertMethodMounted(collection, "list");
      const { trashed, total, ...rest } = params;
      return client.get(endpoint, {
        ...rest,
        ...(trashed ? { trashed: "true" } : {}),
        ...(total === false ? { total: "false" } : {}),
      } as QueryParams);
    },

    async detail(id, options) {
      assertMethodMounted(collection, "detail");
      return client.get(
        recordPath(id),
        options?.trashed ? ({ trashed: "true" } as QueryParams) : undefined
      );
    },

    async create(data) {
      assertMethodMounted(collection, "create");
      const payload = writePayload(collection, data as Record<string, any>, {
        mode: "create",
      });
      const response = await client.post<InferRecord<TCollection>>(endpoint, payload);
      return withSubmittedMetadata(response, payload);
    },

    async update(id, data, options) {
      assertMethodMounted(collection, "update");
      const payload = writePayload(collection, data as Record<string, any>, {
        mode: "update",
        expectedVersion: options?.expectedVersion,
      });
      const headers = ifMatchHeaders(options);
      const response = headers
        ? await client.patch<InferRecord<TCollection>>(recordPath(id), payload, { headers })
        : await client.patch<InferRecord<TCollection>>(recordPath(id), payload);
      return withSubmittedMetadata(response, payload);
    },

    async remove(id, options) {
      assertMethodMounted(collection, "delete");
      const headers = ifMatchHeaders(options);
      return headers
        ? client.delete(recordPath(id), { headers })
        : client.delete(recordPath(id));
    },

    async restore(id) {
      assertMethodMounted(collection, "restore");
      return client.post(`${recordPath(id)}/restore`, {});
    },

    async transition(id, action, options = {}) {
      assertMethodMounted(collection, "transition");
      const payload: Record<string, unknown> = { action };
      if (options.reason !== undefined) payload.reason = options.reason;
      if (options.expectedState !== undefined) {
        payload.expectedState = options.expectedState;
      }
      if (options.expectedVersion !== undefined) {
        payload.expectedVersion = options.expectedVersion;
      }
      return client.post(`${recordPath(id)}/transition`, payload);
    },

    async batchCreate(items) {
      assertMethodMounted(collection, "batch-create");
      return client.post(`${endpoint}/batch-create`, {
        items: items.map((item) =>
          writePayload(collection, item as Record<string, any>, { mode: "create" })
        ),
      });
    },

    async batchUpdate(idsOrItems, data) {
      assertMethodMounted(collection, "batch-update");
      const isPerRow =
        idsOrItems.length > 0 &&
        typeof idsOrItems[0] === "object" &&
        idsOrItems[0] !== null &&
        "data" in (idsOrItems[0] as any);
      if (isPerRow) {
        const items = idsOrItems as Array<{
          id: string | number;
          data: Partial<InferRecord<TCollection>>;
        }>;
        return client.patch(`${endpoint}/batch-update`, {
          items: items.map((item) => ({
            id: item.id,
            data: writePayload(collection, item.data as Record<string, any>, {
              mode: "update",
            }),
          })),
        });
      }
      return client.patch(`${endpoint}/batch-update`, {
        ids: idsOrItems,
        data: writePayload(collection, (data ?? {}) as Record<string, any>, {
          mode: "update",
        }),
      });
    },

    async batchDelete(ids) {
      assertMethodMounted(collection, "batch-delete");
      return client.post(`${endpoint}/batch-delete`, { ids });
    },

    async batchTransition(ids, action, options = {}) {
      assertMethodMounted(collection, "batch-transition");
      return client.post(`${endpoint}/batch-transition`, {
        ids,
        action,
        ...(options.reason !== undefined ? { reason: options.reason } : {}),
      });
    },

    async aggregate(params = {}) {
      assertMethodMounted(collection, "aggregate");
      const { metrics, groupBy, filters, ...rest } = params;
      const response = await client.get(`${endpoint}/aggregate`, {
        ...rest,
        ...(metrics && metrics.length > 0 ? { metrics: metrics.join(",") } : {}),
        ...(groupBy ? { groupBy } : {}),
        ...(filters ? { filters } : {}),
      } as QueryParams);
      // Without groupBy the backend answers one metric object;
      // normalize to a one-row array so consumers render uniformly.
      if (response.data && !Array.isArray(response.data)) {
        return { ...response, data: [response.data] } as any;
      }
      return response as any;
    },

    async importRows(rows, options = {}) {
      assertMethodMounted(collection, "import");
      return client.post(`${endpoint}/import`, {
        rows,
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    },

    async auditTrail(recordId, options) {
      const response = await client.get<AuditEntry[]>(
        `${auditBase}/resource/${encodeURIComponent(collection.name)}/${encodeURIComponent(String(recordId))}`,
        options?.limit ? { limit: options.limit } : undefined
      );
      return Array.isArray(response.data) ? response.data : [];
    },

    async auditList(filter = {}) {
      const response = await client.get<AuditEntry[]>(auditBase, {
        resource: collection.name,
        ...(filter.recordId !== undefined ? { recordId: String(filter.recordId) } : {}),
        ...(filter.action ? { action: filter.action } : {}),
        ...(filter.actorId !== undefined ? { actorId: String(filter.actorId) } : {}),
        ...(filter.limit ? { limit: filter.limit } : {}),
      } as QueryParams);
      return Array.isArray(response.data) ? response.data : [];
    },

    async metadataDefinitions() {
      assertMetadata();
      const response = await client.get<MetadataFieldDefinition[]>(
        `${metadataBase}/definitions`,
        { resource: collection.name } as QueryParams
      );
      const definitions = Array.isArray(response.data) ? response.data : [];
      return [...definitions].sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0)
      );
    },

    async metadataValues(recordId) {
      assertMetadata();
      const response = await client.get<{ values?: MetadataValues }>(
        `${metadataBase}/${encodeURIComponent(collection.name)}/${encodeURIComponent(String(recordId))}`
      );
      return response.data?.values ?? {};
    },

    async metadataValuesMany(recordIds) {
      assertMetadata();
      if (recordIds.length === 0) return {};
      const response = await client.get<Record<string, MetadataValues>>(
        `${metadataBase}/${encodeURIComponent(collection.name)}`,
        { recordIds: recordIds.map(String).join(",") } as QueryParams
      );
      return response.data ?? {};
    },

    async createMetadataDefinition(definition) {
      assertMetadata();
      const response = await client.post<MetadataFieldDefinition>(
        `${metadataBase}/definitions`,
        definition
      );
      return response.data;
    },

    async updateMetadataDefinition(id, updates) {
      assertMetadata();
      const response = await client.put<MetadataFieldDefinition>(
        `${metadataBase}/definitions/${encodeURIComponent(id)}`,
        updates
      );
      return response.data;
    },

    async deleteMetadataDefinition(id) {
      assertMetadata();
      const response = await client.delete(
        `${metadataBase}/definitions/${encodeURIComponent(id)}`
      );
      return (response as any)?.success !== false;
    },
  };
}
