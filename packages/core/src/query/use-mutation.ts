import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { Collection, InferRecord } from "../types/collection.js";
import type { ApiResponse } from "../client/api-client.js";
import { useResourceBinding } from "./use-resource.js";
import { queryKeys } from "./keys.js";

export interface UpdateMutationVariables<TData> {
  id: string | number;
  data: Partial<TData>;
  headers?: Record<string, string>;
  ifMatch?: string | number;
}

export type RemoveMutationVariables =
  | string
  | number
  | { id: string | number; headers?: Record<string, string>; ifMatch?: string | number };

export interface TransitionMutationVariables {
  id: string | number;
  action: string;
  reason?: string;
  expectedState?: string;
  expectedVersion?: string | number;
}

export interface UseCollectionMutationResult<TCollection extends Collection<any>> {
  create: UseMutationResult<ApiResponse<InferRecord<TCollection>>, Error, Partial<InferRecord<TCollection>>>;
  update: UseMutationResult<
    ApiResponse<InferRecord<TCollection>>,
    Error,
    UpdateMutationVariables<InferRecord<TCollection>>
  >;
  remove: UseMutationResult<ApiResponse<unknown>, Error, RemoveMutationVariables>;
  /** Opt-in: throws before any request when `restore` is not mounted. */
  restore: UseMutationResult<
    ApiResponse<InferRecord<TCollection>>,
    Error,
    string | number
  >;
  transition: UseMutationResult<
    ApiResponse<InferRecord<TCollection>>,
    Error,
    TransitionMutationVariables
  >;
  batchCreate: UseMutationResult<
    ApiResponse<InferRecord<TCollection>[]>,
    Error,
    Array<Partial<InferRecord<TCollection>>>
  >;
  batchUpdate: UseMutationResult<
    ApiResponse<InferRecord<TCollection>[]>,
    Error,
    {
      ids?: Array<string | number>;
      data?: Partial<InferRecord<TCollection>>;
      items?: Array<{ id: string | number; data: Partial<InferRecord<TCollection>> }>;
    }
  >;
  batchDelete: UseMutationResult<
    ApiResponse<unknown>,
    Error,
    Array<string | number>
  >;
  batchTransition: UseMutationResult<
    ApiResponse<InferRecord<TCollection>[]>,
    Error,
    { ids: Array<string | number>; action: string; reason?: string }
  >;
}

/**
 * Write operations through the binding layer. Every mutation
 * invalidates the collection's queries (list/detail/aggregate/audit/
 * metadata values share the collection key prefix).
 */
export function useCollectionMutation<TCollection extends Collection<any>>(
  collection: TCollection
): UseCollectionMutationResult<TCollection> {
  const binding = useResourceBinding(collection);
  const queryClient = useQueryClient();

  const invalidate = () => {
    queryClient.invalidateQueries({
      queryKey: queryKeys.collection.all(collection.name),
    });
  };

  const create = useMutation({
    mutationFn: (data: Partial<InferRecord<TCollection>>) => binding.create(data),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: ({ id, data, headers, ifMatch }: UpdateMutationVariables<InferRecord<TCollection>>) =>
      binding.update(id, data, { headers, ifMatch }),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (param: RemoveMutationVariables) => {
      const id = typeof param === "object" ? param.id : param;
      const headers = typeof param === "object" ? param.headers : undefined;
      const ifMatch = typeof param === "object" ? param.ifMatch : undefined;
      return binding.remove(id, { headers, ifMatch });
    },
    onSuccess: invalidate,
  });

  const restore = useMutation({
    mutationFn: (id: string | number) => binding.restore(id),
    onSuccess: invalidate,
  });

  const transition = useMutation({
    mutationFn: ({ id, action, reason, expectedState, expectedVersion }: TransitionMutationVariables) =>
      binding.transition(id, action, { reason, expectedState, expectedVersion }),
    onSuccess: invalidate,
  });

  const batchCreate = useMutation({
    mutationFn: (items: Array<Partial<InferRecord<TCollection>>>) =>
      binding.batchCreate(items),
    onSuccess: invalidate,
  });

  const batchUpdate = useMutation({
    mutationFn: (variables: {
      ids?: Array<string | number>;
      data?: Partial<InferRecord<TCollection>>;
      items?: Array<{ id: string | number; data: Partial<InferRecord<TCollection>> }>;
    }) =>
      variables.items
        ? binding.batchUpdate(variables.items)
        : binding.batchUpdate(variables.ids ?? [], variables.data ?? {}),
    onSuccess: invalidate,
  });

  const batchDelete = useMutation({
    mutationFn: (ids: Array<string | number>) => binding.batchDelete(ids),
    onSuccess: invalidate,
  });

  const batchTransition = useMutation({
    mutationFn: (variables: {
      ids: Array<string | number>;
      action: string;
      reason?: string;
    }) => binding.batchTransition(variables.ids, variables.action, { reason: variables.reason }),
    onSuccess: invalidate,
  });

  return {
    create,
    update,
    remove,
    restore,
    transition,
    batchCreate,
    batchUpdate,
    batchDelete,
    batchTransition,
  };
}
