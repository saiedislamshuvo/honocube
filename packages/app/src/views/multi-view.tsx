import React, { useState, useMemo } from "react";
import { type Collection, type ViewType } from "@honocube/core";
import type { CollectionMultiViewProps } from "../views/types.js";
import { ViewSwitcher } from "./view-switcher.js";
import { TableView } from "./table-view.js";
import { KanbanView } from "./kanban-view.js";
import { CalendarView } from "./calendar-view.js";
import { ListView } from "./list-view.js";
import { GridView } from "./grid-view.js";
import { TreeView } from "./tree-view.js";
import { SpreadsheetView } from "./spreadsheet-view.js";
import { useAppTheme } from "../theme/theme-provider.js";

export function CollectionMultiView<TCollection extends Collection<any>>({
  collection,
  defaultView,
  availableViews: propAvailableViews,
  onRecordClick,
  actions,
  className = "",
}: CollectionMultiViewProps<TCollection>): React.JSX.Element {
  // 1. Resolve available views from collection configuration
  const resolvedAvailableViews: ViewType[] = useMemo(() => {
    if (propAvailableViews && propAvailableViews.length > 0) {
      // Only views that exist are offered; unknown vocabulary (e.g. a
      // removed view type) is dropped instead of silently rendering
      // the table under another name.
      const known: ViewType[] = [
        "table", "list", "grid", "kanban", "calendar", "tree", "spreadsheet",
      ];
      const valid = propAvailableViews.filter((v) => known.includes(v));
      if (valid.length > 0) return valid;
    }

    const views: ViewType[] = ["table"];
    if (collection.kanban) views.push("kanban");
    if (collection.calendar) views.push("calendar");
    if (collection.list) views.push("list");
    if (collection.grid) views.push("grid");
    if (collection.tree) views.push("tree");
    if (collection.spreadsheet) views.push("spreadsheet");

    return views;
  }, [collection, propAvailableViews]);

  // 2. Active View State
  const requestedView = defaultView || collection.defaultView;
  const initialView =
    requestedView && resolvedAvailableViews.includes(requestedView)
      ? requestedView
      : resolvedAvailableViews.includes("table")
        ? "table"
        : resolvedAvailableViews[0] || "table";

  const [activeView, setActiveView] = useState<ViewType>(initialView);

  const appTheme = useAppTheme();
  const TableComponent = appTheme?.components?.views?.table || TableView;
  const KanbanComponent = appTheme?.components?.views?.kanban || KanbanView;
  const CalendarComponent = appTheme?.components?.views?.calendar || CalendarView;
  const ListComponent = appTheme?.components?.views?.list || ListView;
  const GridComponent = appTheme?.components?.views?.grid || GridView;
  const TreeComponent = appTheme?.components?.views?.tree || TreeView;
  const SpreadsheetComponent = appTheme?.components?.views?.spreadsheet || SpreadsheetView;

  return (
    <div className={`space-y-4 ${className}`}>
      {/* 1. Header Toolbar with Title, ViewSwitcher & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b">
        <div>
          <h2 className="text-xl font-bold tracking-tight">
            {collection.label || "Records"}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {resolvedAvailableViews.length > 1 && (
            <ViewSwitcher
              activeView={activeView}
              onViewChange={setActiveView}
              availableViews={resolvedAvailableViews}
            />
          )}

          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      </div>

      {/* 2. Active View Content */}
      {(() => {
        const handleRecordClick = onRecordClick ? (rec: any) => onRecordClick(rec) : undefined;
        switch (activeView) {
          case "kanban":
            return (
              <KanbanComponent
                collection={collection}
                onCardClick={handleRecordClick}
              />
            );

          case "calendar":
            return (
              <CalendarComponent
                collection={collection}
                onEventClick={handleRecordClick}
              />
            );

          case "list":
            return (
              <ListComponent
                collection={collection}
                onItemClick={handleRecordClick}
              />
            );

          case "grid":
            return (
              <GridComponent
                collection={collection}
                onCardClick={handleRecordClick}
              />
            );

          case "tree":
            return (
              <TreeComponent
                collection={collection}
                onNodeClick={handleRecordClick ? (rec: any) => handleRecordClick(rec) : undefined}
              />
            );

          case "spreadsheet":
            return (
              <SpreadsheetComponent
                collection={collection}
              />
            );

          case "table":
          default:
            return (
              <TableComponent
                collection={collection}
                onRowClick={handleRecordClick}
              />
            );
        }
      })()}
    </div>
  );
}
