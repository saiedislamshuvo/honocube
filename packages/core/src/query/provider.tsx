import React, { createContext, useContext, useMemo, useState } from "react";
import {
  QueryClient,
  QueryClientContext,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { AppInstance } from "../types/app.js";
import { type ApiClient, type ApiClientOptions, createApiClient } from "../client/api-client.js";
import type { FormNotifier } from "../form/types.js";

export interface AppContextValue {
  app: AppInstance;
  client: ApiClient;
  /** The TanStack QueryClient the collection hooks run against. */
  queryClient: QueryClient;
  notify?: FormNotifier;
}

export const AppContext = createContext<AppContextValue | null>(null);

export interface AppProviderProps {
  app: AppInstance;
  client?: ApiClient;
  clientOptions?: Partial<ApiClientOptions>;
  /**
   * Your TanStack QueryClient. Resolution order:
   * 1. this prop, when given;
   * 2. an ancestor `<QueryClientProvider>` you already render
   *    (reused as-is — never shadowed with a second cache);
   * 3. a default `new QueryClient()` created once for this provider.
   *
   * Collection hooks (`useCollectionQuery`, mutations, workflow)
   * require a QueryClient; with this provider they always have one,
   * so no separate QueryClientProvider setup is needed to get started.
   * Pass your own client when you want custom defaults, devtools, or
   * a cache shared with non-Honocube queries outside this tree.
   */
  queryClient?: QueryClient;
  notify?: FormNotifier;
  children: React.ReactNode;
}

export function AppProvider({
  app,
  client,
  clientOptions,
  queryClient: queryClientProp,
  notify,
  children,
}: AppProviderProps): React.JSX.Element {
  const apiClient = useMemo(() => {
    if (client) return client;
    return createApiClient({
      ...app,
      ...clientOptions,
    });
  }, [app, client, clientOptions]);

  // A host QueryClientProvider above us wins over creating our own:
  // two clients would split the cache between Honocube hooks and the
  // host's queries. `useQueryClient()` throws when absent, so read
  // the context directly (undefined = no ancestor provider).
  const ancestorQueryClient = useContext(QueryClientContext);
  const [defaultQueryClient] = useState(() => new QueryClient());
  const queryClient = queryClientProp ?? ancestorQueryClient ?? defaultQueryClient;
  const needsOwnProvider = queryClient !== ancestorQueryClient;

  const value = useMemo(
    () => ({ app, client: apiClient, queryClient, notify }),
    [app, apiClient, queryClient, notify]
  );

  const tree = <AppContext.Provider value={value}>{children}</AppContext.Provider>;
  return needsOwnProvider ? (
    <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>
  ) : (
    tree
  );
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used within an <AppProvider>.");
  }
  return context;
}

export function useApiClient(): ApiClient {
  return useApp().client;
}
