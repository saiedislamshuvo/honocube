import type { FieldConfig, InferFieldValue } from "../form/field-types.js";
import type { IFieldBuilder } from "./builder-types.js";

export type AnyFieldDef<TRecord = Record<string, unknown>> =
  | FieldConfig<TRecord>
  | IFieldBuilder<any, any, TRecord>;
import type {
  TableViewConfig,
  ListViewConfig,
  GridViewConfig,
  KanbanViewConfig,
  CalendarViewConfig,
  TreeViewConfig,
  SpreadsheetViewConfig,
  SelectableFieldKeys,
  DateFieldKeys,
  ViewType,
} from "../page/view-types.js";
import type { WorkflowConfig } from "../workflow/config-types.js";

export type PresentationMode = "dialog" | "drawer" | "page" | "inline";

/**
 * Resource operations the backend can mount. `list`/`detail`/`create`/
 * `update`/`delete` are default methods; the rest are opt-in and only
 * exist when the backend resource lists them in `methods` (some also
 * need their config: workflow, import, softDelete). The frontend mirrors
 * that declaration so it never offers an operation the server did not
 * mount. Mirroring is optional: with no `methods` declared, only the
 * default methods are assumed.
 */
export type ResourceMethod =
  | "list"
  | "detail"
  | "create"
  | "update"
  | "delete"
  | "transition"
  | "batch-create"
  | "batch-update"
  | "batch-delete"
  | "batch-transition"
  | "aggregate"
  | "import"
  | "restore"
  | "sync-downstream";

/**
 * Frontend permission mirror, per method. When a permissions config is
 * present at all, a method with no explicit `true` is denied
 * (default-hide, see PermissionPresentation); the server still
 * authorizes every request — this is presentation, never enforcement.
 */
export type CollectionPermissions = Partial<Record<ResourceMethod, boolean>>;

/**
 * How a denied (mounted but ungranted) method is presented:
 * - `hide` (default): the control is not rendered.
 * - `disable`: the control renders disabled, so the operation is
 *   discoverable but not offered.
 * - `show`: the control renders enabled and the server's 403 is the
 *   answer (useful while wiring grants, or when grants are resolved
 *   only server-side).
 * An unmounted opt-in method is always hidden: there is no operation
 * to present, whatever the presentation config says.
 */
export type PermissionPresentation = "hide" | "disable" | "show";

/**
 * The signed-in actor as the host app knows it, used to derive the
 * frontend permission mirror from a backend resource definition
 * (`derivePermissionsFromResource`, or `defineCollection({ resource,
 * actor })`). Roles/permissions come from the host's session — the
 * frontend config stays a separate declaration and no endpoint is
 * consulted (there is no metadata/grants endpoint by design).
 */
export interface PermissionActor {
  roles?: string[];
  /** Permission names the actor holds (backend `permissions` values). */
  permissions?: string[] | Record<string, boolean>;
  /** Host-evaluated permission check, when names alone are not enough. */
  can?: (permission: string, method: ResourceMethod) => boolean;
  /**
   * Host-evaluated answer for a resource `authorize` callback, which
   * the frontend cannot run itself. Without it, an authorize-gated
   * method derives as denied (unknown is not granted; default-hide).
   */
  authorize?: (method: ResourceMethod) => boolean;
}

/** Backend `search` mirror: `false` means the server has no search. */
export type CollectionSearchConfig = false | { fields?: string[] };

/** Filter operators the backend list parser accepts. */
export type FilterOperator = "eq" | "gt" | "gte" | "lt" | "lte" | "like";

/**
 * Backend `filter.allow` mirror for list filter controls, plus the
 * frontend operator offer: one list for every field, or a per-field
 * map. Absent config derives operators from the field type
 * (comparisons for ordered types, equality/contains otherwise).
 */
export interface CollectionFilterConfig {
  allow?: string[];
  operators?: FilterOperator[] | Record<string, FilterOperator[]>;
}

/** Aggregate display config; only rendered when `aggregate` is mounted. */
export interface CollectionAggregateConfig {
  metrics?: string[];
  groupBy?: string;
}

/** Backend pagination mirror (defaults the list engine starts from). */
export interface CollectionPaginationConfig {
  type?: "offset" | "cursor" | "both";
  defaultLimit?: number;
  maxLimit?: number;
}

export interface PresentationConfig {
  create?: PresentationMode;
  edit?: PresentationMode;
  view?: PresentationMode;
}

export interface FormSection<TFieldKeys extends string = string> {
  title?: string;
  description?: string;
  columns?: number;
  fields: TFieldKeys[];
  collapsible?: boolean;
}

export interface FormTab<TFieldKeys extends string = string> {
  label: string;
  icon?: string;
  sections?: FormSection<TFieldKeys>[];
  fields?: TFieldKeys[];
}

export interface FormLayoutConfig<TFieldKeys extends string = string> {
  tabs?: FormTab<TFieldKeys>[];
  sections?: FormSection<TFieldKeys>[];
  columns?: number;
}

export interface SidePanelConfig {
  enabled?: boolean;
  tabs?: Array<"activity" | "comments" | "attachments" | string>;
}

export interface DocumentAction<TRecord = Record<string, unknown>> {
  name: string;
  label: string;
  icon?: string;
  variant?: "default" | "secondary" | "destructive" | "outline";
  execute: (ctx: { record: TRecord; api?: any }) => Promise<void> | void;
  visible?: (ctx: { record: TRecord; user?: Record<string, unknown> }) => boolean;
}

export interface BulkAction {
  name: string;
  label: string;
  icon?: string;
  /** Denied-but-discoverable presentation (`disable`). */
  disabled?: boolean;
  execute: (ctx: { selectedIds: (string | number)[]; api?: any }) => Promise<void> | void;
}

export interface CollectionIdentifier<TFieldKeys extends string = string> {
  field?: TFieldKeys;
  series?: TFieldKeys;
  titleField?: TFieldKeys;
}

export interface CollectionConfig<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
> {
  name: string;
  endpoint?: string;
  label?: string;
  singular?: string;
  icon?: string;
  group?: string;
  hidden?: boolean;
  singleton?: boolean;
  identifier?: CollectionIdentifier<Extract<keyof TFields, string>>;
  fields: TFields;
  form?: FormLayoutConfig<Extract<keyof TFields, string>>;
  table?: TableViewConfig<Extract<keyof TFields, string>>;
  list?: ListViewConfig<Extract<keyof TFields, string>>;
  grid?: GridViewConfig<Extract<keyof TFields, string>>;
  kanban?: KanbanViewConfig<Extract<keyof TFields, string>, SelectableFieldKeys<TFields>>;
  calendar?: CalendarViewConfig<Extract<keyof TFields, string>, DateFieldKeys<TFields>>;
  tree?: TreeViewConfig<Extract<keyof TFields, string>>;
  spreadsheet?: SpreadsheetViewConfig<Extract<keyof TFields, string>>;
  defaultView?: ViewType;
  workflow?: WorkflowConfig<InferRecord<TFields>>;
  /** Backend methods mirrored for opt-in awareness (see ResourceMethod). */
  methods?: ResourceMethod[];
  /** Permission mirror; present config means default-hide (see above). */
  permissions?: CollectionPermissions;
  /**
   * Presentation for denied methods: one value for all, or per method.
   * Defaults to `hide`. An app-level default
   * (`defineApp({ permissions: { presentation } })`) applies when the
   * collection does not declare one.
   */
  permissionPresentation?:
    | PermissionPresentation
    | Partial<Record<ResourceMethod, PermissionPresentation>>;
  /** Backend `metadata: true` mirror: values ride as nested `metadata`. */
  metadata?: boolean;
  /** Metadata plugin routes base. Defaults to `/metadata`. */
  metadataEndpoint?: string;
  /** Audit plugin routes base. Defaults to `/audit-logs`. */
  auditEndpoint?: string;
  /** Backend `search` mirror; `false` hides search (server cannot). */
  search?: CollectionSearchConfig;
  /** Backend `filter.allow` mirror. */
  filter?: CollectionFilterConfig;
  /** Soft-delete stamp field; enables trash/restore presentation. */
  softDelete?: string;
  /** Aggregate summary config; rendered only when mounted + granted. */
  aggregate?: CollectionAggregateConfig;
  /** Backend pagination mirror. */
  pagination?: CollectionPaginationConfig;
  /**
   * Kernel-managed fields that are never client-writable (hidden fields,
   * soft-delete stamp, timestamps, tenant field, naming series, …).
   * Stripped from every write payload and rendered read-only in forms.
   * Derived automatically when importing a backend resource definition.
   */
  systemFields?: string[];
  /** Tenant column name; server-derived, never sent in write payloads. */
  tenantField?: string;
  sidePanel?: SidePanelConfig;
  presentation?: PresentationConfig;
  versionControl?: boolean | { field?: string; strategy?: "optimistic" };
  actions?: DocumentAction<InferRecord<TFields>>[];
  bulkActions?: BulkAction[];
}

export type FieldOverrideMap = Record<string, Partial<FieldConfig<any>> | any>;

export interface BaseDerivedCollectionConfig<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
> {
  name?: string;
  endpoint?: string;
  label?: string;
  singular?: string;
  icon?: string;
  group?: string;
  hidden?: boolean;
  singleton?: boolean;
  identifier?: CollectionIdentifier<string>;
  fields?: FieldOverrideMap | TFields;
  form?: FormLayoutConfig<string>;
  table?: TableViewConfig<string> | any;
  list?: ListViewConfig<string>;
  grid?: GridViewConfig<string>;
  kanban?: KanbanViewConfig<string, string>;
  calendar?: CalendarViewConfig<string, string>;
  tree?: TreeViewConfig<string>;
  defaultView?: ViewType;
  workflow?: WorkflowConfig<any>;
  methods?: ResourceMethod[];
  permissions?: CollectionPermissions;
  permissionPresentation?:
    | PermissionPresentation
    | Partial<Record<ResourceMethod, PermissionPresentation>>;
  /** Actor used to derive `permissions` from the resource definition. */
  actor?: PermissionActor;
  metadata?: boolean;
  metadataEndpoint?: string;
  auditEndpoint?: string;
  search?: CollectionSearchConfig;
  filter?: CollectionFilterConfig;
  softDelete?: string;
  aggregate?: CollectionAggregateConfig;
  pagination?: CollectionPaginationConfig;
  systemFields?: string[];
  tenantField?: string;
  sidePanel?: SidePanelConfig;
  presentation?: PresentationConfig;
  versionControl?: boolean | { field?: string; strategy?: "optimistic" };
  actions?: DocumentAction<any>[];
  bulkActions?: BulkAction[];
}

export interface ResourceCollectionConfig<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
> extends BaseDerivedCollectionConfig<TFields> {
  resource: any;
}

export type TableCollectionConfig<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
> =
  | (BaseDerivedCollectionConfig<TFields> & {
      drizzleTable: any;
      table?: TableViewConfig<string> | any;
    })
  | (BaseDerivedCollectionConfig<TFields> & {
      drizzleTable?: never;
      table: { _: any } | { [key: symbol]: any };
    });

export type DefineCollectionInput<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
> = CollectionConfig<TFields> | ResourceCollectionConfig<TFields> | TableCollectionConfig<TFields>;

export type InferRecord<TFieldsOrCollection> = TFieldsOrCollection extends { fields: infer TFields extends Record<string, any> }
  ? { [K in keyof TFields]: InferFieldValue<TFields[K]> }
  : TFieldsOrCollection extends Record<string, any>
  ? { [K in keyof TFieldsOrCollection]: InferFieldValue<TFieldsOrCollection[K]> }
  : Record<string, unknown>;

export type NormalizedField<T> = T extends { build(): infer TBuilt }
  ? TBuilt extends FieldConfig<any>
    ? TBuilt
    : FieldConfig<any>
  : T extends { toConfig(): infer TBuilt }
  ? TBuilt extends FieldConfig<any>
    ? TBuilt
    : FieldConfig<any>
  : T extends FieldConfig<any>
  ? T
  : FieldConfig<any>;

export type NormalizedFields<TFields extends Record<string, any>> = {
  [K in keyof TFields]: NormalizedField<TFields[K]>;
};

export interface Collection<TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>>
  extends Omit<CollectionConfig<TFields>, "fields"> {
  readonly _isCollection: true;
  endpoint: string;
  label: string;
  fields: NormalizedFields<TFields>;
  defaultView: ViewType;
  getField: (key: keyof TFields) => FieldConfig<any> | undefined;
  getFieldKeys: () => (keyof TFields)[];
}
