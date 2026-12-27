import type { ColumnDef, Row, Table, VisibilityState } from "@tanstack/react-table";
import type { Collection, InferRecord } from "../config/collection-types.js";
import type { ApiClientError } from "../client/errors.js";

export type SortOrder = "asc" | "desc";

export interface SortState {
  field?: string;
  order?: SortOrder;
}

export interface TableUrlState {
  page?: number;
  limit?: number;
  sort?: string;
  search?: string;
  filters?: Record<string, string>;
}

export interface CollectionListPagination {
  page: number;
  limit: number;
  /** Absent in no-total mode (`?total=false` / server `total: "never"`). */
  total?: number;
  totalPages?: number;
  hasNext: boolean;
  hasPrev: boolean;
  nextCursor?: string | null;
  prevCursor?: string | null;
  setPage: (page: number) => void;
  setLimit: (limit: number) => void;
}

export interface CollectionListTrash {
  /** Trash view active: only soft-deleted rows (restore permission). */
  trashed: boolean;
  setTrashed: (trashed: boolean) => void;
}

export interface CollectionListSorting {
  sortField?: string;
  sortOrder?: SortOrder;
  setSort: (field: string, order?: SortOrder) => void;
  clearSort: () => void;
}

export interface CollectionListFilters {
  activeFilters: Record<string, string>;
  setFilter: (key: string, value: string) => void;
  removeFilter: (key: string) => void;
  clearFilters: () => void;
}

export interface CollectionListSearch {
  query: string;
  setQuery: (q: string) => void;
  clearSearch: () => void;
}

export interface CollectionListSelection<TRecord = Record<string, unknown>> {
  selectedRowIds: Record<string, boolean>;
  selectedRows: TRecord[];
  isAllSelected: boolean;
  toggleRowSelected: (id: string, selected?: boolean) => void;
  toggleAllRowsSelected: (selected?: boolean) => void;
  clearSelection: () => void;
}

export interface CollectionListVisibility {
  columnVisibility: VisibilityState;
  setColumnVisibility: (visibility: VisibilityState) => void;
  toggleColumn: (columnId: string, isVisible?: boolean) => void;
}

export interface CollectionListOptions<TCollection extends Collection<any>> {
  initialPage?: number;
  defaultLimit?: number;
  initialSort?: string;
  initialSearch?: string;
  initialFilters?: Record<string, string>;
  /** Start in the trash view (only meaningful with `restore` mounted). */
  initialTrashed?: boolean;
  syncUrl?: boolean;
  searchParams?: URLSearchParams | Record<string, string | string[] | undefined>;
  onUrlChange?: (newUrl: string) => void;
  columns?: ColumnDef<InferRecord<TCollection>, any>[];
  enableRowSelection?: boolean;
  initialRowSelection?: Record<string, boolean>;
  getRowId?: (row: InferRecord<TCollection>, index: number) => string;
}

export interface CollectionListResult<TCollection extends Collection<any>> {
  table: Table<InferRecord<TCollection>>;
  rows: Row<InferRecord<TCollection>>[];
  columns: ColumnDef<InferRecord<TCollection>, any>[];
  /** Resolved relation labels for the current page (field -> id -> label). */
  relationLabels: Record<string, Record<string, string>>;
  data: InferRecord<TCollection>[];
  rawResponse?: any;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: ApiClientError | Error | null;
  pagination: CollectionListPagination;
  sorting: CollectionListSorting;
  filters: CollectionListFilters;
  search: CollectionListSearch;
  trash: CollectionListTrash;
  selection: CollectionListSelection<InferRecord<TCollection>>;
  visibility: CollectionListVisibility;
  refetch: () => Promise<unknown>;
}
