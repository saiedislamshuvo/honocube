/**
 * @honocube/core
 * Pure headless data layer and state machines for HonoCube.
 * Folders: config, client, form, table, page, navigation, workflow,
 * metadata, theme (generic slots), utils. Shell/view prop types live
 * in @honocube/app; plugin screen props in each plugin ./ui.
 * Contains ZERO UI rendering components, styling tokens, or Tailwind dependencies.
 */

export const VERSION = "2.0.2";

// Core Schemas & Derivation Engine
export { defineCollection } from "./config/collection.js";
export { defineApp } from "./config/app.js";
export {
  f,
  field,
  isFieldBuilder,
  unwrapFieldConfig,
  BaseFieldBuilder,
  TextFieldBuilder,
  NumberFieldBuilder,
  SelectFieldBuilder,
  DateFieldBuilder,
  BooleanFieldBuilder,
  RelationFieldBuilder,
  ComputedFieldBuilder,
  JsonFieldBuilder,
  SeriesFieldBuilder,
  SubCollectionFieldBuilder,
  MediaFieldBuilder,
  DateRangeFieldBuilder,
  PhoneFieldBuilder,
  ColorFieldBuilder,
  IconFieldBuilder,
  TagsFieldBuilder,
  SlugFieldBuilder,
  BarcodeFieldBuilder,
  QRCodeFieldBuilder,
  SignatureFieldBuilder,
  RichTextFieldBuilder,
  RepeaterFieldBuilder,
} from "./config/builder.js";
export {
  fromResource,
  fromDrizzleTable,
  deriveContractFromResource,
  derivePermissionsFromResource,
  deriveFieldsFromResource,
  deriveFieldsFromDrizzleTable,
  deriveFieldsFromZod,
  deriveFieldFromDrizzleColumn,
  deriveFieldFromZodType,
  inferFieldTypeFromDrizzleColumn,
  isDrizzleTable,
  getDrizzleTableName,
  getDrizzleColumns,
  getZodShape,
  unwrapZodType,
  unwrapResourceConfig,
} from "./config/derivation.js";
export type { DerivedCollectionDefinition } from "./config/derivation.js";
export {
  DEFAULT_METHODS,
  OPT_IN_METHODS,
  collectionEndpoint,
  hasMethod,
  canUseMethod,
  methodPresentation,
  assertMethodMounted,
  recordIsTrashed,
  searchEnabled,
  systemFieldsOf,
  writePayload,
} from "./config/contract.js";
export type { WritePayloadOptions } from "./config/contract.js";

// Client & Network
export { createApiClient, paginationMetaOf } from "./client/api-client.js";
export { createResourceBinding } from "./client/binding.js";
export type {
  ResourceBinding,
  ListParams,
  AggregateParams,
  WriteOptions,
} from "./client/binding.js";
export { ApiClientError } from "./client/errors.js";
export type {
  ApiClient,
  ApiClientOptions,
  ApiResponse,
  PaginationMeta,
  PaginationParams,
  QueryParams,
  RequestOptions,
} from "./client/api-client.js";
export type { ErrorEnvelope } from "./client/errors.js";

// React Query Hooks & Provider
export { queryKeys } from "./client/keys.js";
export { AppContext, AppProvider, useApp, useApiClient } from "./client/provider.js";
export type { AppContextValue, AppProviderProps } from "./client/provider.js";
export { useCollectionQuery } from "./client/use-query.js";
export type {
  UseCollectionDetailOptions,
  UseCollectionListOptions,
  UseCollectionQueryOptions,
} from "./client/use-query.js";
export { useCollectionMutation } from "./client/use-mutation.js";
export type {
  UseCollectionMutationResult,
  UpdateMutationVariables,
  RemoveMutationVariables,
  TransitionMutationVariables,
} from "./client/use-mutation.js";
export {
  useResourceBinding,
  useMethodPresentation,
  useBoundCollection,
  useCollectionAggregate,
  useAuditTrail,
} from "./client/use-resource.js";
export type { BoundCollection } from "./client/use-resource.js";

// Relation label resolution (foreign key -> target label)
export {
  useRelationLabels,
  resolveRelationLabels,
  relationEndpointFor,
  relationRecordLabel,
  relationLabel,
  clearRelationLabelCache,
  type RelationLabels,
} from "./client/relation-labels.js";

// Headless Table & List Engine
export { useCollectionList } from "./table/use-collection-list.js";
export {
  FILTER_OPERATORS,
  FILTER_OPERATOR_LABELS,
  filterOperatorsFor,
  filterKey,
  parseFilterKey,
} from "./table/filters.js";
export {
  localStorageSavedViews,
  newSavedViewId,
  type SavedView,
  type SavedViewStorage,
} from "./table/saved-views.js";
export { generateColumnsFromCollection } from "./table/columns.js";
export {
  parseTableStateFromUrl,
  serializeTableStateToUrl,
  syncUrlState,
} from "./table/url-sync.js";
export type {
  CollectionListFilters,
  CollectionListOptions,
  CollectionListPagination,
  CollectionListResult,
  CollectionListSearch,
  CollectionListTrash,
  CollectionListSelection,
  CollectionListSorting,
  CollectionListVisibility,
  SortOrder,
  SortState,
  TableUrlState,
} from "./table/types.js";

// Headless Form & Record Engine
export { useCollectionForm } from "./form/use-collection-form.js";
export { createChildCollectionHelper } from "./form/child.js";
export { useChildCollection } from "./form/use-child-collection.js";
export { evaluateComputedFields } from "./form/computed.js";
export { evaluateFieldCapability } from "./form/capabilities.js";
export { validateField, validateRecord } from "./form/validation.js";
export { getDefaultFormValues } from "./form/defaults.js";
export type {
  CollectionFormOptions,
  CollectionFormReturn,
  FieldCapabilityState,
  FormFieldState,
  FormMode,
  ChildCollectionHelper,
  FormNotifier,
  RevisionConflict,
  ConflictResolutionAction,
} from "./form/types.js";

// Optimistic Concurrency Control (OCC) Primitives
export {
  generateETag,
  parseETag,
  isRevisionConflict,
  extractConflictDetails,
} from "./client/etag.js";

// Headless Workflow State Machine Engine
export { useCollectionWorkflow } from "./workflow/use-workflow.js";
export {
  getCurrentWorkflowState,
  getStateMetadata,
  isRecordLocked,
  getAvailableTransitions,
  workflowField,
  workflowTransitions,
  kanbanMovePlan,
  type KanbanMovePlan,
} from "./workflow/engine.js";
export type {
  AvailableTransition,
  WorkflowStateMeta,
  UseWorkflowOptions,
  UseWorkflowReturn,
} from "./workflow/types.js";

// Routing Resolution Engine
export { resolveWorkspaceRoute } from "./page/resolve-route.js";
export type {
  WorkspaceRouteType,
  WorkspaceResolvedRoute,
  WorkspacePageProps,
  WorkspaceDashboardProps,
  CollectionDetailPageProps,
} from "./page/types.js";

// Theme Contracts
export {
  createTheme,
  isHonoCubeTheme,
  resolveTheme,
} from "./theme/theme-contract.js";
export type {
  HonoCubeTheme,
  ThemeComponents,
} from "./theme/theme-contract.js";

// Shell/view prop types live in @honocube/app (generic views), each
// plugin's ./ui (plugin screens), and @honocube/ui/extras (charts/
// barcode) — core is headless. The field-renderer contract stays here:
export type {
  FieldRendererProps,
  FieldRenderer,
  FieldRenderers,
} from "./form/types.js";

// Utilities & Formatting
export { toHumanLabel, formatCellValue, formatFileSize, shiftDecimal, selectOptionOf } from "./utils/format.js";
export { slugify, type SlugifyOptions } from "./utils/slug.js";

// Schema, Field, Collection & App Types
export type {
  AnyFieldDef,
  NormalizedField,
  NormalizedFields,
  Collection,
  CollectionConfig,
  BaseDerivedCollectionConfig,
  ResourceCollectionConfig,
  TableCollectionConfig,
  DefineCollectionInput,
  FieldOverrideMap,
  InferRecord,
  FormLayoutConfig,
  FormTab,
  FormSection,
  PresentationMode,
  PresentationConfig,
  SidePanelConfig,
  DocumentAction,
  BulkAction,
  CollectionIdentifier,
  ResourceMethod,
  CollectionPermissions,
  PermissionPresentation,
  PermissionActor,
  CollectionSearchConfig,
  CollectionFilterConfig,
  FilterOperator,
  CollectionAggregateConfig,
  CollectionPaginationConfig,
} from "./config/collection-types.js";

export type {
  IFieldBuilder,
  ITextFieldBuilder,
  INumberFieldBuilder,
  ISelectFieldBuilder,
  IDateFieldBuilder,
  IBooleanFieldBuilder,
  IRelationFieldBuilder,
  IComputedFieldBuilder,
  IJsonFieldBuilder,
  ISeriesFieldBuilder,
  ISubCollectionFieldBuilder,
  IMediaFieldBuilder,
  IDateRangeFieldBuilder,
  IPhoneFieldBuilder,
  IColorFieldBuilder,
  IIconFieldBuilder,
  ITagsFieldBuilder,
  ISlugFieldBuilder,
  IBarcodeFieldBuilder,
  IQRCodeFieldBuilder,
  ISignatureFieldBuilder,
  IRichTextFieldBuilder,
  IRepeaterFieldBuilder,
} from "./config/builder-types.js";

export type {
  BaseFieldType,
  MediaAsset,
  FieldCapabilityContext,
  DynamicRule,
  SelectOption,
  BaseFieldConfig,
  TextFieldConfig,
  NumberFieldConfig,
  DateFieldConfig,
  BooleanFieldConfig,
  SelectFieldConfig,
  JsonFieldConfig,
  SeriesFieldConfig,
  RelationFieldConfig,
  SubCollectionFieldConfig,
  ComputedFieldConfig,
  MediaFieldConfig,
  DateRangeValue,
  DateRangeFieldConfig,
  PhoneFieldConfig,
  ColorFieldConfig,
  IconFieldConfig,
  TagsFieldConfig,
  SlugFieldConfig,
  BarcodeFieldConfig,
  QRCodeFieldConfig,
  SignatureFieldConfig,
  RichTextFieldConfig,
  RichTextToolbarTool,
  RepeaterFieldConfig,
  FieldConfig,
  InferFieldValue,
} from "./form/field-types.js";

export type {
  ViewType,
  TableViewConfig,
  ListViewConfig,
  GridViewConfig,
  KanbanViewConfig,
  CalendarViewConfig,
  TreeViewConfig,
  SpreadsheetViewConfig,
  SelectableFieldKeys,
  DateFieldKeys,
  NumericFieldKeys,
  TextFieldKeys,
} from "./page/view-types.js";

export type {
  WorkflowVariant,
  WorkflowState,
  WorkflowTransition,
  WorkflowConfig,
} from "./workflow/config-types.js";

export type {
  AuthType,
  AuthConfig,
  TenantConfig,
  IdempotencyConfig,
  CustomNavigationLink,
  NavigationItem,
  NavigationGroup,
  AppConfig,
  AppInstance,
  ShellElementPosition,
  AppLayoutConfig,
  ThemeMode,
  ColorPreset,
  ThemeConfig,
} from "./config/app-types.js";


// Realtime SSE / Event Bus Engine
export {
  createRealtimeClient,
  setupRealtimeCacheSync,
  RealtimeContext,
  RealtimeProvider,
  useRealtimeClient,
  useRealtimeStatus,
  useRealtimeSubscription,
} from "./client/realtime.js";

export type {
  RealtimeConnectionStatus,
  RealtimeEvent,
  RealtimeClientOptions,
  RealtimeEventListener,
  RealtimeStatusListener,
  RealtimeClient,
  RealtimeProviderProps,
} from "./client/realtime.js";


// Event-Driven Notification Rules Engine — per-user inbox + email (Issue #140)
export {
  getNestedValue,
  interpolateTemplate,
  evaluateCondition,
  evaluateRule,
  renderNotification,
  formatRelativeTime,
  validateNotificationRule,
  NOTIFICATION_CHANNEL_TYPES,
} from "@honocube/contracts";

export type {
  NotificationSeverity,
  NotificationChannelType,
  ConditionOperator,
  NotificationCondition,
  NotificationChannelConfig,
  NotificationTemplate,
  NotificationRule,
  InAppNotification,
  DispatchedNotification,
  NotificationAudience,
  NotificationRecipient,
  NotificationRecipientContext,
  NotificationRecipientResolver,
  NotificationEmailHandler,
} from "@honocube/contracts";

// Per-resource metadata fields (definitions/values; UI unbound)
export {
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveDefinitions,
  effectiveMetadataValues,
  injectMetadataIntoCollection,
  extractMetadata,
  mergeMetadataWithRecord,
  withMetadataValues,
} from "./metadata/runtime.js";

export type {
  MetadataFieldType,
  MetadataFieldDefinition,
  MetadataValues,
} from "./metadata/runtime.js";

// Low-Code Workflow Automation Engine (Issue #142)
export type {
  AutomationTriggerEvent,
  AutomationActionType,
  AutomationCondition,
  AutomationActionConfig,
  AutomationRule,
  AutomationActionResult,
  AutomationExecutionResult,
  ActionHandler,
  AutomationEngineOptions,
  AutomationEngine,
} from "@honocube/contracts";

// Declarative Outbound Webhook Management & Delivery Logging (Issue #143)
export {
  generateWebhookSecret,
  isWebhookEventMatch,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@honocube/contracts";

export type {
  WebhookEndpoint,
  WebhookDeliveryRecord,
  WebhookDeliveryFilter,
  WebhookManagerOptions,
  WebhookManager,
} from "@honocube/contracts";

// Comprehensive Activity Logging & Mutation Audit Trail (Issue #144)
export type {
  AuditManager,
  AuditManagerOptions,
  AuditQueryFilter,
  AuditEntry,
  AuditFieldDiff,
  AuditAction,
} from "@honocube/contracts";

// Visual Navigation Menu Builder and Sidebar Customizer (Issue #145)
export {
  buildDefaultNavigation,
  applyNavigationMenu,
} from "./navigation/menu.js";

export type {
  NavigationItemType,
  NavigationMenuItemConfig,
  NavigationMenuGroupConfig,
  NavigationMenuConfig,
} from "./navigation/menu.js";



// Custom Domain & Subdomain Routing (Issue #150)
export {
  isValidDomain,
  formatDomainUrl,
} from "@honocube/contracts";

export type {
  DomainType,
  DomainStatus,
  SslStatus,
  DnsRecordInstruction,
  DomainMapping,
  DomainManagerOptions,
  DomainResolution,
  DomainManager,
} from "@honocube/contracts";

// Multi-Currency Management & Foreign Exchange Rate Conversion (Issue #152)
export {
  normalizeDecimal, parseDecimal, isDecimalString, roundDecimal,
  decimalAdd, decimalSub, decimalMul, decimalDiv, decimalCompare,
  decimalSum, formatDecimal,
  STANDARD_CURRENCIES,
  DEFAULT_BASE_CURRENCY,
  DEFAULT_EXCHANGE_RATES,
  getCurrencyDefinition,
  formatMoney,
  convertCurrency,
  snapshotMoney,
} from "@honocube/contracts";

export type {
  DecimalString, DecimalInput,
  CurrencyDefinition,
  ExchangeRate,
  MoneyValue,
  CurrencyFormatOptions,
  ConversionResult,
  MoneySnapshot,
  RateLookupOptions,
  CurrencyManagerConfig,
} from "@honocube/contracts";









