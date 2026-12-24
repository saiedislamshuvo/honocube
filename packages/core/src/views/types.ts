export type {
  BarcodeScannerOptions,
  BarcodeCameraScannerProps,
  BarcodeScannerDialogProps,
} from "@honocube/contracts";

import type React from "react";
import type { Collection, InferRecord, BulkAction } from "../types/collection.js";
import type { CollectionListOptions } from "../table/types.js";
import type { FormMode, FormFieldState, ChildCollectionHelper, RevisionConflict } from "../form/types.js";
import type { FieldConfig, SubCollectionFieldConfig, DateRangeValue } from "../types/fields.js";
import type { ViewType } from "../types/views.js";
import type { AvailableTransition } from "../workflow/types.js";
import type { InAppNotification, NotificationRule } from "../notifications/rules.js";
import type { MetadataFieldDefinition } from "../metadata/runtime.js";
import type { AutomationRule, AutomationExecutionResult } from "../automation/index.js";
import type { WebhookEndpoint, WebhookDeliveryRecord, AuditEntry, DomainMapping } from "@honocube/contracts";
import type { NavigationMenuConfig } from "../navigation/menu.js";
import type { ShellTenant } from "../shell/types.js";
import type {
  EmailTemplate,
  EmailLayout,
  EmailTokenDefinition,
  RenderedEmail,
} from "@honocube/contracts";
import type {
  CurrencyDefinition,
  ExchangeRate,
  ConversionResult,
} from "../currency/types.js";

export interface TableViewProps<TCollection extends Collection<any>> {
  /**
   * The collection schema definition to render.
   */
  collection: TCollection;

  /**
   * Options passed to the headless collection list engine (initialPage, defaultLimit, etc.).
   */
  options?: CollectionListOptions<TCollection>;

  /**
   * Callback invoked when a user clicks on a table row.
   */
  onRowClick?: (record: InferRecord<TCollection>) => void;

  /**
   * Whether to display the search bar in the toolbar. Defaults to true.
   */
  showSearch?: boolean;

  /**
   * Whether to display the filter pill bar and add filter dropdown. Defaults to true.
   */
  showFilters?: boolean;

  /**
   * Whether to display the column visibility selector. Defaults to true.
   */
  showColumnSelector?: boolean;

  /**
   * Whether to enable row selection checkboxes and bulk action bar. Defaults to true.
   */
  enableRowSelection?: boolean;

  /**
   * Custom bulk actions available when rows are selected (overrides or supplements collection.bulkActions).
   */
  bulkActions?: BulkAction[];

  /**
   * Custom actions or buttons to display on the right side of the toolbar (e.g. "+ New Record").
   */
  actions?: React.ReactNode;

  /**
   * Custom CSS class name for the root container.
   */
  className?: string;

  /**
   * Custom message to show when no records are found. Defaults to "No records found."
   */
  emptyText?: string;

  /**
   * Custom message to show while loading. Defaults to "Loading..."
   */
  loadingText?: string;

  /**
   * Whether in-table instant boolean toggle switches are enabled. Defaults to true.
   */
  enableInlineToggle?: boolean;

  /**
   * Callback fired when a boolean field is toggled directly inside a table row.
   */
  onToggleField?: (
    record: InferRecord<TCollection>,
    fieldKey: string,
    nextValue: boolean
  ) => Promise<void> | void;

  /**
   * Callback fired when a boolean field is toggled in bulk across selected rows.
   */
  onBulkToggle?: (
    selectedIds: Array<string | number>,
    fieldKey: string,
    value?: boolean
  ) => Promise<void> | void;
}

export interface FormViewProps<TCollection extends Collection<any>> {
  /**
   * The collection schema definition to render.
   */
  collection: TCollection;

  /**
   * Record ID if editing an existing record.
   */
  id?: string | number;

  /**
   * Initial values to seed the form.
   */
  initialValues?: Partial<InferRecord<TCollection>>;

  /**
   * Explicit form mode override ("create" | "edit" | "view").
   */
  mode?: FormMode;

  /**
   * Callback invoked upon successful submission.
   */
  onSuccess?: (record: InferRecord<TCollection>) => void;

  /**
   * Callback invoked upon submission error.
   */
  onError?: (error: Error) => void;

  /**
   * Callback invoked when user clicks cancel.
   */
  onCancel?: () => void;

  /**
   * Custom submit handler. If omitted, uses default API mutation.
   */
  onSubmit?: (
    values: InferRecord<TCollection>,
    context: { id?: string | number; api: any }
  ) => Promise<void> | void;

  /**
   * User context passed to dynamic field rules.
   */
  user?: Record<string, unknown>;

  /**
   * Parent record context if this form is nested.
   */
  parentRecord?: Record<string, unknown>;

  /**
   * Custom form title override.
   */
  title?: string;

  /**
   * Custom form description override.
   */
  description?: string;

  /**
   * Additional action buttons to render in the header or footer.
   */
  actions?: React.ReactNode;

  /**
   * Custom CSS class name for the root container.
   */
  className?: string;

  /**
   * Whether to display the form header card. Defaults to true.
   */
  showHeader?: boolean;

  /**
   * Whether to display the form footer action bar. Defaults to true.
   */
  showFooter?: boolean;

  /**
   * Custom label for the primary submit button.
   */
  submitLabel?: string;

  /**
   * Whether to display a contextual floating save bar when form values are dirty.
   */
  floatingSaveBar?: boolean;

  /**
   * Whether to guard against accidental navigation or tab closure when form has unsaved changes.
   * Defaults to true.
   */
  unsavedChangesGuard?: boolean;

  /**
   * Callback invoked when an optimistic concurrency control (OCC) or revision conflict is detected.
   */
  onConflict?: (conflict: RevisionConflict<InferRecord<TCollection>>) => void | Promise<void>;

  /**
   * Whether to display the revision conflict resolution dialog automatically when a conflict occurs.
   * Defaults to true.
   */
  revisionConflictDialog?: boolean;

  /** Host-registered renderers for plugin field types, keyed by field.type. */
  fieldRenderers?: FieldRenderers;
}

export interface FloatingSaveBarProps {
  isDirty?: boolean;
  isSubmitting?: boolean;
  onSave?: (e?: React.FormEvent) => void | Promise<void>;
  onDiscard?: () => void | Promise<void>;
  saveLabel?: string;
  discardLabel?: string;
  showDiscard?: boolean;
  message?: React.ReactNode;
  visible?: boolean;
  actions?: React.ReactNode;
  className?: string;
}

export interface UnsavedChangesDialogProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface FormDialogProps<TCollection extends Collection<any>>
  extends Omit<FormViewProps<TCollection>, "className"> {
  /**
   * Controlled open state for the dialog modal.
   */
  open?: boolean;

  /**
   * Event callback invoked when dialog open state changes.
   */
  onOpenChange?: (open: boolean) => void;

  /**
   * Optional trigger button or element that opens the dialog.
   */
  trigger?: React.ReactNode;

  /**
   * Custom CSS class name for the dialog content wrapper.
   */
  dialogClassName?: string;
}

export interface FormSheetProps<TCollection extends Collection<any>>
  extends Omit<FormViewProps<TCollection>, "className"> {
  /**
   * Controlled open state for the sheet drawer.
   */
  open?: boolean;

  /**
   * Event callback invoked when sheet open state changes.
   */
  onOpenChange?: (open: boolean) => void;

  /**
   * Optional trigger button or element that opens the sheet drawer.
   */
  trigger?: React.ReactNode;

  /**
   * Which side of the viewport the drawer slides from. Defaults to "right".
   */
  side?: "top" | "bottom" | "left" | "right";

  /**
   * Custom CSS class name for the sheet content wrapper.
   */
  sheetClassName?: string;
}

export interface FormPageProps<TCollection extends Collection<any>>
  extends FormViewProps<TCollection> {
  /**
   * URL to navigate back to when the back button is clicked.
   */
  backUrl?: string;

  /**
   * Callback invoked when the user clicks the back button.
   */
  onBack?: () => void;
}

/**
 * Props handed to a host-registered field renderer. Plugin field types
 * (media/image pickers, barcode/QR, charts) are opt-in: the generic
 * form knows no plugin, the host registers renderers by field type,
 * e.g. `{ ...mediaFieldRenderers }` from "@honocube/media/ui".
 * Unregistered plugin field types fall back to a plain text input that
 * preserves the stored value — never a fake picker.
 */
export interface FieldRendererProps {
  name: string;
  field: FieldConfig<any>;
  value: any;
  onChange: (value: any) => void;
  disabled?: boolean;
  values?: Record<string, any>;
  hasError?: boolean;
}
export type FieldRenderer = React.ComponentType<FieldRendererProps>;
export type FieldRenderers = Record<string, FieldRenderer>;

export interface FormFieldProps {
  /** Host-registered renderers for plugin field types, keyed by field.type. */
  fieldRenderers?: FieldRenderers;
  /**
   * Field key name.
   */
  name: string;

  /**
   * Field schema configuration.
   */
  field: FieldConfig<any>;

  /**
   * Reactive field state from TanStack form engine.
   */
  fieldState: FormFieldState<any>;

  /**
   * Callback invoked when the field value changes.
   */
  onChange: (value: any) => void;

  /**
   * Whether the field input should be disabled.
   */
  disabled?: boolean;

  /**
   * Custom CSS class name for the field container.
   */
  className?: string;

  /**
   * Current snapshot of form record values, used by dependent fields like slugs.
   */
  values?: Record<string, any>;
}

export interface SlugInputFieldProps {
  id?: string;
  name: string;
  value?: string | null;
  onChange: (value: string) => void;
  sourceValue?: string;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  separator?: string;
  lowercase?: boolean;
  locked?: boolean;
  onLockChange?: (locked: boolean) => void;
  slugify?: (text: string) => string;
  hasError?: boolean;
  className?: string;
}

export interface TagsInputFieldProps {
  id?: string;
  name?: string;
  value?: string[] | string | null;
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  maxTags?: number;
  suggestions?: string[];
  delimiters?: string[];
  allowDuplicates?: boolean;
  hasError?: boolean;
  className?: string;
}

export interface ColorPickerFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (color: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  presets?: string[];
  format?: "hex" | "rgb" | "hsl";
  hasError?: boolean;
  className?: string;
}

export interface IconPickerFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (icon: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  icons?: string[];
  hasError?: boolean;
  className?: string;
}

export interface PhoneInputFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (phone: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  defaultCountry?: string;
  allowedCountries?: string[];
  preferredCountries?: string[];
  hasError?: boolean;
  className?: string;
}

export interface DateRangePickerProps {
  id?: string;
  name?: string;
  value?: DateRangeValue | string | null;
  onChange: (value: DateRangeValue) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  includeTime?: boolean;
  format?: string;
  presets?: boolean | string[];
  hasError?: boolean;
  className?: string;
}

export interface MaskedNumericInputProps {
  id?: string;
  name?: string;
  value?: number | string | null;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  prefix?: string;
  suffix?: string;
  format?: "currency" | "percent" | "number" | string;
  currencyCode?: string;
  thousandSeparator?: boolean | string;
  allowNegative?: boolean;
  padDecimals?: boolean;
  hasError?: boolean;
  className?: string;
}

export interface BarcodeFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  format?: "code128" | "code39" | "ean13" | "upca";
  displayValue?: boolean;
  width?: number;
  height?: number;
  hasError?: boolean;
  className?: string;
  showScanner?: boolean;
}

export interface QRCodeFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  size?: number;
  level?: "L" | "M" | "Q" | "H";
  includeMargin?: boolean;
  hasError?: boolean;
  className?: string;
  showScanner?: boolean;
}

export interface SignaturePadProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  readOnly?: boolean;
  penColor?: string;
  backgroundColor?: string;
  penWidth?: number;
  width?: number;
  height?: number;
  format?: "image/png" | "image/svg+xml" | "image/jpeg";
  signerName?: string;
  signedAt?: string;
  hasError?: boolean;
  className?: string;
}

export interface RichTextEditorProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  toolbar?: Array<"headings" | "bold" | "italic" | "underline" | "strike" | "bulletList" | "orderedList" | "blockquote" | "codeBlock" | "link" | "clear">;
  minHeight?: number;
  maxHeight?: number;
  format?: "html" | "markdown" | "json";
  hasError?: boolean;
  className?: string;
}

export interface ComboboxOption {
  value: string | number;
  label: string;
  subtitle?: string;
  disabled?: boolean;
  data?: Record<string, unknown>;
}

export interface AsyncComboboxProps {
  id?: string;
  name?: string;
  value?: string | number | null;
  onChange: (value: string | number | null, option?: ComboboxOption | null) => void;
  target?: string;
  endpoint?: string;
  valueKey?: string;
  labelKey?: string;
  subtitleKey?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  loadingText?: string;
  disabled?: boolean;
  readOnly?: boolean;
  clearable?: boolean;
  searchable?: boolean;
  pageSize?: number;
  debounceMs?: number;
  filterParams?: Record<string, unknown>;
  options?: ComboboxOption[];
  fetchOptions?: (
    query: string,
    page: number,
    signal?: AbortSignal
  ) => Promise<{ options: ComboboxOption[]; hasMore?: boolean; total?: number }>;
  resolveOption?: (
    value: string | number,
    signal?: AbortSignal
  ) => Promise<ComboboxOption | null>;
  className?: string;
  hasError?: boolean;
  createInline?: boolean;
  createTitle?: string;
  createDescription?: string;
  createCollection?: any;
  onCreate?: (nameOrQuery: string) => Promise<ComboboxOption | Record<string, unknown> | null | void>;
}

export interface RepeaterFieldProps {
  id?: string;
  name: string;
  value?: any[];
  onChange: (value: any[]) => void;
  fields?: Record<string, any>;
  schema?: Record<string, any>;
  label?: string;
  description?: string;
  minItems?: number;
  maxItems?: number;
  layout?: "table" | "cards" | "stack";
  addButtonText?: string;
  itemLabel?: string;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  allowReorder?: boolean;
  allowClone?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  hasError?: boolean;
  className?: string;
}

export interface ChildTableProps {
  /**
   * Field key name.
   */
  name: string;

  /**
   * Sub-collection field configuration.
   */
  field: SubCollectionFieldConfig<any>;

  /**
   * Headless child collection helper managing line items CRUD.
   */
  childHelper: ChildCollectionHelper<any>;

  /**
   * Whether the child table is in read-only / disabled mode.
   */
  disabled?: boolean;

  /**
   * Custom CSS class name for the child table container.
   */
  className?: string;
}

export interface KanbanColumn {
  value: string;
  label: string;
  color?: string;
}

export interface KanbanViewProps<TCollection extends Collection<any>> {
  collection: TCollection;
  groupBy?: string;
  columns?: KanbanColumn[];
  onCardClick?: (record: InferRecord<TCollection>) => void;
  onCardMove?: (record: InferRecord<TCollection>, newColumnValue: string) => Promise<void> | void;
  onAddCard?: (columnValue: string) => void;
  className?: string;
  emptyText?: string;
}

export interface CalendarViewProps<TCollection extends Collection<any>> {
  collection: TCollection;
  startField?: string;
  endField?: string;
  titleField?: string;
  colorField?: string;
  initialDate?: Date;
  onEventClick?: (record: InferRecord<TCollection>) => void;
  onDateClick?: (date: Date) => void;
  className?: string;
}

export interface ListViewProps<TCollection extends Collection<any>> {
  collection: TCollection;
  titleField?: string;
  subtitleField?: string;
  metaField?: string;
  badgeField?: string;
  onItemClick?: (record: InferRecord<TCollection>) => void;
  className?: string;
  emptyText?: string;
}

export interface GridViewProps<TCollection extends Collection<any>> {
  collection: TCollection;
  titleField?: string;
  subtitleField?: string;
  bodyField?: string;
  badgeField?: string;
  imageField?: string;
  columns?: number;
  onCardClick?: (record: InferRecord<TCollection>) => void;
  className?: string;
  emptyText?: string;
}

export interface TreeNode<TRecord = Record<string, unknown>> {
  id: string | number;
  label: string;
  title?: string;
  record: TRecord;
  parentId?: string | number | null;
  children: TreeNode<TRecord>[];
  depth: number;
  hasChildren: boolean;
  description?: string;
  icon?: string;
  badge?: string;
  order?: number;
}

export interface TreeViewProps<TCollection extends Collection<any> = Collection<any>> {
  collection: TCollection;
  data?: Array<InferRecord<TCollection>>;
  parentField?: string;
  labelField?: string;
  titleField?: string;
  descriptionField?: string;
  iconField?: string;
  badgeField?: string;
  orderField?: string;
  initialExpandedDepth?: number;
  defaultExpandedKeys?: Array<string | number>;
  onNodeClick?: (record: InferRecord<TCollection>, node?: TreeNode<InferRecord<TCollection>>) => void;
  onNodeExpand?: (node: TreeNode<InferRecord<TCollection>>, expanded: boolean) => void;
  onAddChild?: (parentRecord: InferRecord<TCollection>, parentNode?: TreeNode<InferRecord<TCollection>>) => void;
  onReparent?: (record: InferRecord<TCollection>, newParentId: string | number | null) => Promise<void> | void;
  searchable?: boolean;
  actions?: React.ReactNode;
  allowDragAndDrop?: boolean;
  className?: string;
  emptyText?: string;
}

export interface ViewSwitcherProps {
  activeView: ViewType;
  onViewChange: (view: ViewType) => void;
  availableViews?: ViewType[];
  className?: string;
}

export interface CollectionMultiViewProps<TCollection extends Collection<any>> {
  collection: TCollection;
  defaultView?: ViewType;
  availableViews?: ViewType[];
  onRecordClick?: (record: InferRecord<TCollection>) => void;
  actions?: React.ReactNode;
  className?: string;
}

export interface SettingsPanelProps<TCollection extends Collection<any> = Collection<any>> {
  collection: TCollection;
  data?: InferRecord<TCollection>;
  title?: React.ReactNode;
  description?: React.ReactNode;
  activeTab?: string;
  onTabChange?: (tabKey: string) => void;
  onSave?: (values: Record<string, any>) => Promise<void> | void;
  onSuccess?: (savedRecord: InferRecord<TCollection>) => void;
  onError?: (error: Error) => void;
  actions?: React.ReactNode;
  showHeader?: boolean;
  showSaveBar?: boolean;
  saveLabel?: string;
  className?: string;
}

// ---------------------------------------------------------------------------
// Document Header & Collaboration Types
// ---------------------------------------------------------------------------

export interface AuditFieldDiff {
  field: string;
  from?: unknown;
  to?: unknown;
}

export interface AuditActivity {
  id: string;
  actor: {
    name: string;
    avatar?: string;
  };
  action: string;
  timestamp: string | Date;
  diffs?: AuditFieldDiff[];
}

export interface DocumentComment {
  id: string;
  author: {
    name: string;
    avatar?: string;
  };
  content: string;
  createdAt: string | Date;
}

export interface DocumentAttachment {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
  uploadedAt: string | Date;
  url?: string;
}

export interface WorkflowActionBarProps<TCollection extends Collection<any>> {
  collection: TCollection;
  record: InferRecord<TCollection>;
  user?: Record<string, unknown>;
  onTransitionSuccess?: (
    updatedRecord: InferRecord<TCollection>,
    transition: AvailableTransition<InferRecord<TCollection>>
  ) => void;
  onTransitionError?: (error: Error) => void;
  className?: string;
}

export interface DocumentHeaderProps<TCollection extends Collection<any>> {
  collection: TCollection;
  record: InferRecord<TCollection>;
  title?: React.ReactNode;
  identifier?: React.ReactNode;
  subtitle?: React.ReactNode;
  user?: Record<string, unknown>;
  onBack?: () => void;
  backHref?: string;
  onTransitionSuccess?: (
    updatedRecord: InferRecord<TCollection>,
    transition: AvailableTransition<InferRecord<TCollection>>
  ) => void;
  onTransitionError?: (error: Error) => void;
  onAction?: (actionKey: "print" | "duplicate" | "delete" | string) => void;
  actions?: React.ReactNode;
  extraActions?: React.ReactNode;
  showWorkflow?: boolean;
  actionsMenuOpen?: boolean;
  className?: string;
}

export interface SidePanelProps<TCollection extends Collection<any> = Collection<any>> {
  collection?: TCollection;
  recordId?: string | number;
  activities?: AuditActivity[];
  comments?: DocumentComment[];
  attachments?: DocumentAttachment[];
  onAddComment?: (content: string) => Promise<void> | void;
  onUploadAttachment?: (file: File) => Promise<void> | void;
  onDeleteAttachment?: (attachmentId: string) => Promise<void> | void;
  currentUser?: {
    name: string;
    avatar?: string;
  };
  defaultTab?: "activity" | "comments" | "attachments";
  tabs?: Array<"activity" | "comments" | "attachments">;
  isOpen?: boolean;
  onClose?: () => void;
  className?: string;
}

// ---------------------------------------------------------------------------
// Interactive Analytics & Chart Types
// ---------------------------------------------------------------------------

export type {
  ChartSeries,
  ChartDataPoint,
  BaseChartProps,
  LineChartProps,
  AreaChartProps,
  BarChartProps,
  PieChartItem,
  DonutChartProps,
  SparklineProps,
} from "@honocube/contracts";

export interface MetricCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  trend?: {
    value: number | string;
    direction: "up" | "down" | "neutral";
    label?: string;
  };
  sparklineData?: number[];
  sparklineColor?: string;
  icon?: React.ReactNode;
  className?: string;
}

export interface AnalyticsChartCardProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  timeRange?: string;
  onTimeRangeChange?: (range: string) => void;
  timeRangeOptions?: Array<{ label: string; value: string }>;
  className?: string;
}

// ---------------------------------------------------------------------------
// Spreadsheet Grid View Types
// ---------------------------------------------------------------------------

export interface SpreadsheetCellChange {
  rowIndex: number;
  colIndex: number;
  columnKey: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface SpreadsheetColumn {
  key: string;
  label: string;
  type?: "text" | "number" | "boolean" | "select" | "date" | "currency";
  width?: number | string;
  readOnly?: boolean;
  options?: Array<{ label: string; value: string | number }>;
  format?: (val: unknown) => string;
  formula?: (row: Record<string, unknown>, allRows: Record<string, unknown>[]) => unknown;
  summary?: "sum" | "avg" | "count" | "min" | "max" | ((values: unknown[]) => unknown);
  defaultValue?: unknown;
}

export interface SpreadsheetViewProps<TCollection extends Collection<any>> {
  collection?: TCollection;
  data?: Array<InferRecord<TCollection>>;
  initialData?: Array<Record<string, unknown>>;
  columns?: SpreadsheetColumn[];
  onDataChange?: (data: Record<string, unknown>[], changes: SpreadsheetCellChange[]) => void;
  onSave?: (data: Record<string, unknown>[]) => Promise<void> | void;
  readOnly?: boolean;
  allowAddRows?: boolean;
  allowDeleteRows?: boolean;
  showFormulaBar?: boolean;
  showSummaryRow?: boolean;
  showToolbar?: boolean;
  className?: string;
  emptyText?: string;
}

// ---------------------------------------------------------------------------
// Print-Optimized Document Layout Types (Issue #122)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Client-side PDF Export Engine & Document Types (Issue #133)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Barcode & QR Code Hardware/Camera Scanner Types (Issue #123)
// ---------------------------------------------------------------------------

export interface RealtimeIndicatorProps {
  client?: any;
  showLabel?: boolean;
  onReconnect?: () => void;
  className?: string;
}

export interface RealtimeToastNotifierProps {
  client?: any;
  resourceLabels?: Record<string, string>;
  filter?: (event: any) => boolean;
  formatMessage?: (event: any) => { title: string; description?: string } | null;
}

export interface BulkMediaIngestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionName?: string;
  records: any[];
  identifierFields?: string[];
  mediaFields?: string[];
  defaultIdentifierField?: string;
  defaultMediaField?: string;
  onIngest?: (result: {
    matches: any[];
    strategy: "replace" | "append" | "skip";
    targetField: string;
    identifierField: string;
  }) => Promise<any> | void;
  isIngesting?: boolean;
}

export interface BulkMediaIngestButtonProps {
  records: any[];
  collectionName?: string;
  identifierFields?: string[];
  mediaFields?: string[];
  defaultIdentifierField?: string;
  defaultMediaField?: string;
  onIngest?: (result: any) => Promise<any> | void;
  label?: string;
  className?: string;
  variant?: "default" | "outline" | "secondary" | "ghost";
  size?: "default" | "sm" | "lg" | "icon";
}

export interface NotificationBellProps {
  notifications?: InAppNotification[];
  unreadCount?: number;
  onMarkAsRead?: (id: string) => void;
  onMarkAllAsRead?: () => void;
  onNotificationClick?: (notification: InAppNotification) => void;
  className?: string;
}

export interface NotificationRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule?: Partial<NotificationRule>;
  availableResources?: string[];
  onSaveRule?: (rule: NotificationRule) => void | Promise<void>;
  isSaving?: boolean;
}

export interface MetadataManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionName: string;
  metadata?: MetadataFieldDefinition[];
  onSaveField?: (field: MetadataFieldDefinition) => Promise<any> | void;
  onDeleteField?: (id: string) => Promise<any> | void;
  isLoading?: boolean;
}

export interface MetadataFormSectionProps {
  metadata: MetadataFieldDefinition[];
  values: Record<string, any>;
  onChange: (name: string, value: any) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
  className?: string;
}

export interface AutomationRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule?: Partial<AutomationRule>;
  availableResources?: string[];
  onSaveRule?: (rule: AutomationRule) => void | Promise<void>;
  isSaving?: boolean;
}

export interface AutomationHistoryViewProps {
  logs?: AutomationExecutionResult[];
  onClearLogs?: () => void;
  isLoading?: boolean;
  className?: string;
}

export interface WebhookManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint?: Partial<WebhookEndpoint>;
  availableResources?: string[];
  onSaveEndpoint?: (endpoint: WebhookEndpoint) => void | Promise<void>;
  onTestEndpoint?: (endpoint: Partial<WebhookEndpoint>) => Promise<WebhookDeliveryRecord>;
  isSaving?: boolean;
}

export interface WebhookDeliveriesViewProps {
  deliveries?: WebhookDeliveryRecord[];
  endpoints?: WebhookEndpoint[];
  onRetryDelivery?: (deliveryId: string) => void | Promise<void>;
  onClearDeliveries?: () => void | Promise<void>;
  isLoading?: boolean;
  className?: string;
}

export interface AuditTrailViewProps {
  entries?: AuditEntry[];
  /** Collection to fetch the trail for when `entries` is not supplied. */
  collection?: Collection<any>;
  resource?: string;
  recordId?: string | number;
  onClearAudit?: () => void;
  isLoading?: boolean;
  className?: string;
}

export interface NavigationMenuBuilderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialConfig?: NavigationMenuConfig;
  availableCollections?: Collection<any>[];
  availableRoles?: string[];
  onSaveConfig?: (config: NavigationMenuConfig) => void | Promise<void>;
  isSaving?: boolean;
}

export interface SidebarCustomizerProps {
  menuConfig: NavigationMenuConfig;
  onChange: (config: NavigationMenuConfig) => void;
  availableCollections?: Collection<any>[];
  onReset?: () => void;
  className?: string;
}

export interface ForeignKeySelectorProps extends AsyncComboboxProps {
  label?: string;
  description?: string;
  required?: boolean;
}

export interface EmailTemplateEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  template?: Partial<EmailTemplate>;
  layouts?: EmailLayout[];
  availableTokens?: EmailTokenDefinition[];
  onSave?: (template: EmailTemplate) => void | Promise<void>;
  onSendTest?: (to: string, rendered: RenderedEmail) => void | Promise<void>;
  sampleData?: Record<string, any>;
  className?: string;
}

export interface EmailTemplatesManagerProps {
  templates?: EmailTemplate[];
  layouts?: EmailLayout[];
  availableTokens?: EmailTokenDefinition[];
  onSaveTemplate?: (template: EmailTemplate) => void | Promise<void>;
  onDeleteTemplate?: (templateId: string) => void | Promise<void>;
  onSendTest?: (to: string, rendered: RenderedEmail) => void | Promise<void>;
  className?: string;
}

export interface TokenPickerProps {
  tokens?: EmailTokenDefinition[];
  onSelectToken: (token: string) => void;
  className?: string;
  buttonLabel?: string;
}

export interface CustomDomainDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string | number;
  existingDomain?: DomainMapping;
  onSave?: (domain: string, isPrimary?: boolean) => void | Promise<void>;
  onVerify?: (domainId: string) => void | Promise<void>;
  isSubmitting?: boolean;
  className?: string;
}

export interface DomainSettingsViewProps {
  tenantId: string | number;
  tenantName?: string;
  subdomain?: string;
  rootDomain?: string;
  domains?: DomainMapping[];
  onAddDomain?: (domain: string, isPrimary?: boolean) => void | Promise<void>;
  onVerifyDomain?: (domainId: string) => void | Promise<void>;
  onSetPrimary?: (domainId: string) => void | Promise<void>;
  onRemoveDomain?: (domainId: string) => void | Promise<void>;
  className?: string;
}

