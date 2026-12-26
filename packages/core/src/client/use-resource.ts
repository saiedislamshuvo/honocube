import { useContext, useMemo } from "react";
import {
  QueryClient,
  QueryClientContext,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  Collection,
  PermissionPresentation,
  ResourceMethod,
} from "../config/collection-types.js";
import {
  createResourceBinding,
  type AggregateParams,
  type ResourceBinding,
} from "./binding.js";
import { methodPresentation } from "../config/contract.js";
import {
  injectMetadataIntoCollection,
  type MetadataFieldDefinition,
} from "../metadata/runtime.js";
import type { AuditEntry } from "@honocube/contracts";
import { AppContext, useApiClient } from "./provider.js";
import { queryKeys } from "./keys.js";

// Standalone rendering (no provider at all) must not crash: hooks
// below run disabled against a throwaway client when no
// QueryClientProvider ancestor exists. AppProvider always supplies
// a real one, so this only covers provider-less rendering.
const standaloneQueryClient = new QueryClient();
function useSafeQueryClient(): QueryClient {
  return useContext(QueryClientContext) ?? standaloneQueryClient;
}

/** The binding for a collection against the provider's API client. */
export function useResourceBinding<TCollection extends Collection<any>>(
  collection: TCollection
): ResourceBinding<TCollection> {
  const client = useApiClient();
  return useMemo(
    () => createResourceBinding(collection, client),
    [collection, client]
  );
}

/**
 * Presentation for a method, honoring the app-level default
 * (`defineApp({ permissions: { presentation } })`) when the
 * collection does not declare its own. Safe without a provider.
 */
export function useMethodPresentation(
  collection: Collection<any>,
  method: ResourceMethod
): PermissionPresentation {
  const context = useContext(AppContext);
  return methodPresentation(
    collection,
    method,
    context?.app?.permissions?.presentation
  );
}

export interface BoundCollection<TCollection extends Collection<any>> {
  /** Collection with runtime metadata fields injected (when enabled). */
  collection: TCollection;
  metadataDefinitions: MetadataFieldDefinition[];
  isLoading: boolean;
  error: Error | null;
}

/**
 * Binds a collection to its runtime metadata: when the collection
 * mirrors `metadata: true`, definitions are fetched from the metadata
 * plugin and injected as fields, so form/detail/list render them like
 * any declared field. Without the opt-in this is the collection
 * itself and no request is made. A definitions failure surfaces as
 * `error` and the plain collection keeps working.
 */
export function useBoundCollection<TCollection extends Collection<any>>(
  collection: TCollection,
  options: { enabled?: boolean } = {}
): BoundCollection<TCollection> {
  const context = useContext(AppContext);
  const binding = useMemo(
    () => (context ? createResourceBinding(collection, context.client) : null),
    [collection, context]
  );
  const enabled =
    Boolean(collection.metadata) && options.enabled !== false && binding !== null;
  const queryClient = useSafeQueryClient();
  const query = useQuery(
    {
      queryKey: queryKeys.collection.metadataDefinitions(collection.name),
      queryFn: () => binding!.metadataDefinitions(),
      enabled,
      staleTime: 60_000,
    },
    queryClient
  );
  const definitions = useMemo(
    () => (enabled && query.data ? query.data : []),
    [enabled, query.data]
  );
  const bound = useMemo(
    () =>
      definitions.length > 0
        ? injectMetadataIntoCollection(collection, definitions)
        : collection,
    [collection, definitions]
  );
  return {
    collection: bound,
    metadataDefinitions: definitions,
    isLoading: enabled && query.isLoading,
    error: (query.error as Error | null) ?? null,
  };
}

/**
 * Aggregate summary for a collection. Only queries when the opt-in
 * `aggregate` method is mounted and granted (or shown); otherwise the
 * result is disabled and no request is made — no dead aggregate UI.
 */
export function useCollectionAggregate<TCollection extends Collection<any>>(
  collection: TCollection,
  params: AggregateParams = {},
  options: { enabled?: boolean } = {}
): UseQueryResult<Array<Record<string, unknown>>> {
  const context = useContext(AppContext);
  const binding = useMemo(
    () => (context ? createResourceBinding(collection, context.client) : null),
    [collection, context]
  );
  const presentation = useMethodPresentation(collection, "aggregate");
  // Granted, or denied-but-shown (server answers); hide/disable and
  // unmounted never query.
  const enabled = options.enabled !== false && presentation === "show" && binding !== null;
  const queryClient = useSafeQueryClient();
  return useQuery(
    {
      queryKey: queryKeys.collection.aggregate(
        collection.name,
        params as Record<string, unknown>
      ),
      queryFn: async () => {
        const response = await binding!.aggregate(params);
        return Array.isArray(response.data) ? response.data : [];
      },
      enabled,
    },
    queryClient
  );
}

/**
 * A record's audit trail from the audit plugin. Disabled (no request)
 * without a record id; a missing/unmounted audit plugin surfaces as a
 * query error the caller may render as "no activity".
 */
export function useAuditTrail<TCollection extends Collection<any>>(
  collection: TCollection,
  recordId: string | number | undefined,
  options: { enabled?: boolean; limit?: number } = {}
): UseQueryResult<AuditEntry[]> {
  const context = useContext(AppContext);
  const binding = useMemo(
    () => (context ? createResourceBinding(collection, context.client) : null),
    [collection, context]
  );
  const queryClient = useSafeQueryClient();
  return useQuery(
    {
      queryKey: queryKeys.collection.audit(collection.name, recordId),
      queryFn: () => binding!.auditTrail(recordId as string | number, options),
      enabled:
        binding !== null &&
        options.enabled !== false &&
        recordId !== undefined &&
        recordId !== null &&
        recordId !== "",
    },
    queryClient
  );
}
