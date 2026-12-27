import React, { useMemo, useState } from "react";
import {
  Search,
  X,
  SlidersHorizontal,
  Plus,
  Trash2,
  UploadCloud,
} from "lucide-react";
import {
  Button,
  Input,
  Badge,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@honocube/ui";
import {
  toHumanLabel,
  filterOperatorsFor,
  filterKey,
  parseFilterKey,
  FILTER_OPERATOR_LABELS,
  localStorageSavedViews,
  newSavedViewId,
  type Collection,
  type BulkAction,
  type CollectionListFilters,
  type CollectionListSearch,
  type CollectionListSelection,
  type CollectionListSorting,
  type CollectionListVisibility,
  type FilterOperator,
  type SavedView,
  type SavedViewStorage,
} from "@honocube/core";

export interface TableToolbarProps<TCollection extends Collection<any>> {
  collection: TCollection;
  search: CollectionListSearch;
  filters: CollectionListFilters;
  visibility: CollectionListVisibility;
  selection: CollectionListSelection<any>;
  bulkActions?: BulkAction[];
  showSearch?: boolean;
  showFilters?: boolean;
  showColumnSelector?: boolean;
  showImport?: boolean;
  onImport?: () => void;
  /**
   * Host-supplied import control, e.g. <ImportButton collection={...} />
   * from "@honocube/import/ui". The generic toolbar imports no plugin;
   * showImport without onImport/importAction renders nothing.
   */
  importAction?: React.ReactNode;
  /** Trash view toggle; rendered only when restore is presentable. */
  trash?: {
    trashed: boolean;
    setTrashed: (trashed: boolean) => void;
    disabled?: boolean;
  };
  /** Sorting state, so saved views can capture/apply it. */
  sorting?: CollectionListSorting;
  /** Saved-view persistence; defaults to localStorage. */
  savedViewStorage?: SavedViewStorage;
  actions?: React.ReactNode;
}

export function TableToolbar<TCollection extends Collection<any>>({
  collection,
  search,
  filters,
  visibility,
  selection,
  bulkActions,
  showSearch = true,
  showFilters = true,
  showColumnSelector = true,
  showImport = false,
  onImport,
  importAction,
  trash,
  sorting,
  savedViewStorage = localStorageSavedViews,
  actions,
}: TableToolbarProps<TCollection>): React.JSX.Element {
  const [filterField, setFilterField] = useState<string>("");
  const [filterOperator, setFilterOperator] = useState<FilterOperator>("eq");
  const [filterValue, setFilterValue] = useState<string>("");
  const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);
  const [savedViewName, setSavedViewName] = useState<string>("");
  const [isViewsPopoverOpen, setIsViewsPopoverOpen] = useState(false);
  const savedViewsEnabled = collection.table?.savedViews !== false;
  const configViews = useMemo<SavedView[]>(
    () =>
      Array.isArray(collection.table?.savedViews)
        ? collection.table.savedViews.map((view) => ({ ...view, source: "config" as const }))
        : [],
    [collection.table?.savedViews]
  );
  const [userViews, setUserViews] = useState<SavedView[]>(() =>
    savedViewsEnabled ? savedViewStorage.load(collection.name) : []
  );

  const applySavedView = (view: SavedView) => {
    filters.clearFilters();
    for (const [key, value] of Object.entries(view.filters ?? {})) {
      filters.setFilter(key, value);
    }
    search.setQuery(view.search ?? "");
    if (view.columns) visibility.setColumnVisibility(view.columns);
    if (sorting) {
      if (view.sort) {
        const desc = view.sort.startsWith("-");
        const field = desc ? view.sort.slice(1) : view.sort.split(":")[0];
        sorting.setSort(field!, view.sort.endsWith(":desc") || desc ? "desc" : "asc");
      } else {
        sorting.clearSort();
      }
    }
    setIsViewsPopoverOpen(false);
  };

  const saveCurrentView = () => {
    const name = savedViewName.trim();
    if (!name) return;
    const view: SavedView = {
      id: newSavedViewId(),
      name,
      filters: { ...filters.activeFilters },
      search: search.query || undefined,
      sort: sorting?.sortField
        ? sorting.sortOrder === "desc"
          ? `-${sorting.sortField}`
          : sorting.sortField
        : undefined,
      columns: { ...visibility.columnVisibility },
      source: "user",
    };
    const next = [...userViews.filter((v) => v.name !== name), view];
    setUserViews(next);
    savedViewStorage.save(collection.name, next);
    setSavedViewName("");
    setIsViewsPopoverOpen(false);
  };

  const deleteSavedView = (id: string) => {
    const next = userViews.filter((v) => v.id !== id);
    setUserViews(next);
    savedViewStorage.save(collection.name, next);
  };

  const activeFilterEntries = Object.entries(filters.activeFilters);
  const selectedCount = Object.keys(selection.selectedRowIds).filter(
    (k) => selection.selectedRowIds[k]
  ).length;

  const handleAddFilter = () => {
    if (filterField.trim() && filterValue.trim()) {
      filters.setFilter(filterKey(filterField, filterOperator), filterValue);
      setFilterField("");
      setFilterOperator("eq");
      setFilterValue("");
      setIsFilterPopoverOpen(false);
    }
  };

  const allFieldKeys = collection.getFieldKeys ? collection.getFieldKeys() : Object.keys(collection.fields || {});
  const visibleFieldKeys = allFieldKeys.filter(
    (key) => collection.getField(String(key))?.visible !== false
  );
  // Filter controls offer only fields the backend allowlist accepts;
  // a filter the server ignores is a dead control.
  const filterFieldKeys = collection.filter?.allow
    ? visibleFieldKeys.filter((key) => collection.filter!.allow!.includes(String(key)))
    : visibleFieldKeys;
  const fieldKeys = visibleFieldKeys;

  return (
    <div className="flex flex-col gap-3">
      {/* 1. Main Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search Input */}
          {showSearch && (
            <div className="relative min-w-[200px] sm:min-w-[260px]">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={search.query}
                onChange={(e) => search.setQuery(e.target.value)}
                placeholder={`Search ${collection.label || "records"}...`}
                className="pl-8 pr-8 h-9"
              />
              {search.query && (
                <button
                  type="button"
                  onClick={search.clearSearch}
                  className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                  <span className="sr-only">Clear search</span>
                </button>
              )}
            </div>
          )}

          {/* Add Filter Popover */}
          {showFilters && (
            <Popover open={isFilterPopoverOpen} onOpenChange={setIsFilterPopoverOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-1.5">
                  <Plus className="h-4 w-4" />
                  <span>Filter</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-3 space-y-3" align="start">
                <div className="font-medium text-sm">Add Filter</div>
                <div className="space-y-2">
                  <Select value={filterField} onValueChange={(value) => { setFilterField(value); setFilterOperator("eq"); }}>
                    <SelectTrigger className="w-full h-8 px-2 text-xs">
                      <SelectValue placeholder="Select field..." />
                    </SelectTrigger>
                    <SelectContent>
                      {filterFieldKeys.map((key) => (
                        <SelectItem key={String(key)} value={String(key)} className="text-xs">
                          {collection.getField(String(key))?.label || toHumanLabel(String(key))}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {filterField && (
                    <Select
                      value={filterOperator}
                      onValueChange={(value) => setFilterOperator(value as FilterOperator)}
                    >
                      <SelectTrigger className="w-full h-8 px-2 text-xs" aria-label="Filter operator">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {filterOperatorsFor(
                          filterField,
                          collection.getField(filterField),
                          collection.filter
                        ).map((operator) => (
                          <SelectItem key={operator} value={operator} className="text-xs">
                            {FILTER_OPERATOR_LABELS[operator]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Input
                    placeholder="Filter value..."
                    value={filterValue}
                    onChange={(e) => setFilterValue(e.target.value)}
                    className="h-8 text-xs"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddFilter();
                    }}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => setIsFilterPopoverOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 text-xs"
                    onClick={handleAddFilter}
                    disabled={!filterField || !filterValue}
                  >
                    Apply
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          )}

          {/* Column Visibility Selector */}
          {showColumnSelector && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-1.5">
                  <SlidersHorizontal className="h-4 w-4" />
                  <span>Columns</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-48">
                {fieldKeys.map((colKey) => {
                  const keyStr = String(colKey);
                  const isVisible = visibility.columnVisibility[keyStr] !== false;
                  return (
                    <DropdownMenuCheckboxItem
                      key={keyStr}
                      checked={isVisible}
                      onCheckedChange={() => visibility.toggleColumn(keyStr)}
                    >
                      {collection.getField(keyStr)?.label || toHumanLabel(keyStr)}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Saved named views (config + user-persisted) */}
          {savedViewsEnabled && (
            <Popover open={isViewsPopoverOpen} onOpenChange={setIsViewsPopoverOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-1.5" data-testid="saved-views-trigger">
                  <span>Views</span>
                  {(configViews.length + userViews.length) > 0 && (
                    <Badge variant="secondary" className="px-1.5 py-0 text-xs font-normal">
                      {configViews.length + userViews.length}
                    </Badge>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-3 space-y-3" align="start">
                <div className="font-medium text-sm">Saved views</div>
                {configViews.length + userViews.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No saved views yet. Set filters, search, sort, or columns, then save them under a name.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {[...configViews, ...userViews].map((view) => (
                      <div key={view.id} className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 flex-1 justify-start text-xs"
                          data-testid={`saved-view-${view.id}`}
                          onClick={() => applySavedView(view)}
                        >
                          {view.name}
                          {view.source === "config" && (
                            <span className="text-muted-foreground">(shared)</span>
                          )}
                        </Button>
                        {view.source !== "config" && (
                          <button
                            type="button"
                            aria-label={`Delete view ${view.name}`}
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => deleteSavedView(view.id)}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    placeholder="Name this view..."
                    value={savedViewName}
                    onChange={(e) => setSavedViewName(e.target.value)}
                    className="h-8 text-xs"
                    aria-label="Saved view name"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveCurrentView();
                    }}
                  />
                  <Button
                    size="sm"
                    className="h-8 text-xs"
                    disabled={!savedViewName.trim()}
                    onClick={saveCurrentView}
                  >
                    Save
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
        {/* Custom Actions (e.g. + New, Import) */}
        <div className="flex items-center gap-2">
          {trash && (
            <Button
              type="button"
              variant={trash.trashed ? "default" : "outline"}
              size="sm"
              className="gap-1.5 h-9"
              data-testid="trash-toggle"
              aria-pressed={trash.trashed}
              disabled={trash.disabled}
              onClick={() => trash.setTrashed(!trash.trashed)}
            >
              <Trash2 className="h-4 w-4" />
              <span>{trash.trashed ? "Trash" : "View trash"}</span>
            </Button>
          )}
          {showImport && (
            onImport ? (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 h-9"
                onClick={onImport}
              >
                <UploadCloud className="h-4 w-4" />
                <span>Import</span>
              </Button>
            ) : (
              importAction ?? null
            )
          )}
          {actions}
        </div>
      </div>

      {/* 2. Active Filter Pills */}
      {showFilters && activeFilterEntries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs text-muted-foreground font-medium">Filters:</span>
          {activeFilterEntries.map(([key, value]) => {
            const { field: filterFieldKey, operator } = parseFilterKey(key);
            return (
            <Badge
              key={key}
              variant="secondary"
              className="gap-1.5 pl-2.5 pr-1.5 py-0.5 text-xs font-normal"
            >
              <span>
                {`${collection.getField(filterFieldKey)?.label || toHumanLabel(filterFieldKey)} ${FILTER_OPERATOR_LABELS[operator]} `}
                <strong>{value}</strong>
              </span>
              <button
                type="button"
                onClick={() => filters.removeFilter(key)}
                className="hover:text-foreground text-muted-foreground"
              >
                <X className="h-3 w-3" />
                <span className="sr-only">Remove filter</span>
              </button>
            </Badge>
            );
          })}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={filters.clearFilters}
          >
            Clear all
          </Button>
        </div>
      )}

      {/* 3. Floating Bulk Action Toolbar */}
      {selectedCount > 0 && (
        <div className="flex items-center justify-between rounded-md border bg-muted/70 px-4 py-2 shadow-sm animate-in fade-in">
          <span className="text-sm font-medium">
            {selectedCount} row{selectedCount > 1 ? "s" : ""} selected
          </span>
          <div className="flex items-center gap-2">
            {bulkActions?.map((action) => (
              <Button
                key={action.name}
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs"
                data-testid={`bulk-action-${action.name}`}
                disabled={action.disabled}
                onClick={() =>
                  action.execute({
                    selectedIds: Object.keys(selection.selectedRowIds).filter(
                      (k) => selection.selectedRowIds[k]
                    ),
                  })
                }
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{action.label}</span>
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs"
              onClick={selection.clearSelection}
            >
              Deselect
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
