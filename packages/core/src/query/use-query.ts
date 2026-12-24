import { useQuery, type UseQueryOptions, type UseQueryResult } from "@tanstack/react-query";
import type { Collection, InferRecord } from "../types/collection.js";
import type { ApiResponse, QueryParams } from "../client/api-client.js";
import { useResourceBinding } from "./use-resource.js";
import { queryKeys } from "./keys.js";

export interface UseCollectionListOptions<TCollection extends Collection<any>> {
  collection: TCollection;
  id?: never;
  params?: QueryParams & { trashed?: boolean; total?: boolean };
  queryOptions?: Omit<UseQueryOptions<ApiResponse<InferRecord<TCollection>[]>>, "queryKey" | "queryFn">;
}

export interface UseCollectionDetailOptions<TCollection extends Collection<any>> {
  collection: TCollection;
  id: string | number;
  params?: QueryParams & { trashed?: boolean };
  queryOptions?: Omit<UseQueryOptions<ApiResponse<InferRecord<TCollection>>>, "queryKey" | "queryFn">;
}

export type UseCollectionQueryOptions<TCollection extends Collection<any>> =
  | UseCollectionListOptions<TCollection>
  | UseCollectionDetailOptions<TCollection>;

/**
 * List/detail reads through the binding layer: endpoint, id encoding,
 * trash visibility, and opt-in mount checks come from the collection
 * definition, not from string building at the call site. Detail rows
 * carry the server's `allowedActions` when workflow transition is
 * mounted; list rows do too.
 */
export function useCollectionQuery<TCollection extends Collection<any>>(
  options: UseCollectionDetailOptions<TCollection>
): UseQueryResult<ApiResponse<InferRecord<TCollection>>>;
export function useCollectionQuery<TCollection extends Collection<any>>(
  options: UseCollectionListOptions<TCollection>
): UseQueryResult<ApiResponse<InferRecord<TCollection>[]>>;
export function useCollectionQuery<TCollection extends Collection<any>>(
  options: UseCollectionQueryOptions<TCollection>
): UseQueryResult<any> {
  const { collection, id, params, queryOptions } = options;
  const binding = useResourceBinding(collection);

  const isDetail = id !== undefined && id !== null && id !== "";
  const queryKey = isDetail
    ? queryKeys.collection.detail(collection.name, id)
    : queryKeys.collection.list(collection.name, params);

  return useQuery({
    queryKey,
    queryFn: () =>
      isDetail
        ? binding.detail(id, { trashed: params?.trashed })
        : binding.list(params),
    ...queryOptions,
  } as any);
}
