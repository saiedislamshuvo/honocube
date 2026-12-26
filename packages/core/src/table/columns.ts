import type { ColumnDef } from "@tanstack/react-table";
import type { Collection, InferRecord } from "../config/collection-types.js";
import { toHumanLabel, formatCellValue } from "../utils/format.js";

export function generateColumnsFromCollection<TCollection extends Collection<any>>(
  collection: TCollection,
  customColumns?: ColumnDef<InferRecord<TCollection>, any>[]
): ColumnDef<InferRecord<TCollection>, any>[] {
  if (customColumns && customColumns.length > 0) {
    return customColumns;
  }

  const explicit =
    collection.table?.columns && collection.table.columns.length > 0
      ? collection.table.columns
      : undefined;
  // Default columns skip fields the server strips (visible: false);
  // an explicit column list is the developer's choice and stands.
  const columnKeys: string[] =
    explicit ??
    (collection.getFieldKeys() as string[]).filter(
      (key) => collection.getField(key)?.visible !== false
    );

  return columnKeys.map((key) => {
    const field = collection.getField(key);
    const label = field?.label || toHumanLabel(key);

    const colDef: ColumnDef<InferRecord<TCollection>, any> = {
      id: key,
      // Metadata values may arrive nested (`record.metadata[key]`)
      // before the binding merges them flat; resolve either shape.
      accessorFn: (row: any) =>
        row?.[key] !== undefined ? row[key] : row?.metadata?.[key],
      header: label,
      cell: ({ getValue }) => {
        const val = getValue();
        return formatCellValue(val, field);
      },
    };

    return colDef;
  });
}
