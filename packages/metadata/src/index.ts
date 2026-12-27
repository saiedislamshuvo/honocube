/**
 * @honocube/metadata — per-resource metadata: typed field definitions
 * plus per-record values in the resource's own `<resource>_metadatas`
 * table.
 *
 * Port-first: persistence behind MetadataDefinitionStore /
 * MetadataValueStore, passed explicitly; the kernel imposes no
 * schema. (RFC 0002 §3.1.) Enable per resource with `metadata: true`
 * on the resource config. Dynamic custom objects
 * (`createCustomObjectService`, same plugin) are the opt-in second
 * half: runtime-defined objects + validated records.
 */

export { createMetadataPlugin } from "./plugin.js";
export type { MetadataPluginOptions } from "./plugin.js";
export {
  createMetadataService,
  MetadataNotEnabledError,
  isMetadataNotEnabledError,
} from "./service.js";
export type { MetadataService, MetadataServiceOptions } from "./service.js";
export {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
  MetadataDefinitionDuplicateError,
  isMetadataDefinitionDuplicateError,
  createMemoryCustomObjectStore,
  createMemoryCustomRecordStore,
  CustomObjectDuplicateError,
  isCustomObjectDuplicateError,
  CustomRecordDuplicateError,
  isCustomRecordDuplicateError,
} from "./store.js";
export type {
  MetadataDefinitionStore,
  MetadataValueStore,
  CustomObjectStore,
  CustomRecordStore,
} from "./store.js";
export {
  createCustomObjectService,
  CustomObjectNotFoundError,
  isCustomObjectNotFoundError,
  CustomObjectInUseError,
  isCustomObjectInUseError,
} from "./custom-objects.js";
export type {
  CustomObjectService,
  CustomObjectServiceOptions,
} from "./custom-objects.js";

export type {
  CustomObjectDefinition,
  CustomObjectField,
  CustomRecord,
  CustomRecordQuery,
  CustomRecordPage,
  MetadataFieldType,
  MetadataFieldDefinition,
  MetadataValues,
  MetadataRecord,
  MetadataValidationResult,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export {
  METADATA_FIELD_TYPES,
  MetadataValidationError,
  isMetadataValidationError,
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveDefinitions,
  effectiveMetadataValues,
  validateCustomObjectDefinition,
  validateCustomRecordValues,
  effectiveCustomObjects,
  applyCustomRecordQuery,
  CustomObjectQueryError,
  isCustomObjectQueryError,
  CUSTOM_OBJECT_NAME_PATTERN,
  CUSTOM_OBJECT_RESERVED_FIELD_NAMES,
} from "@honocube/contracts";

export {
  createSettingsService,
  createMemorySettingsStore,
  createSettingsPlugin,
} from "./settings.js";
export type {
  SettingsServiceOptions,
  SettingsPluginOptions,
} from "./settings.js";
export type {
  SettingRecord,
  SettingValue,
  SettingsScopeArg,
  SettingsService,
  SettingsStore,
} from "@honocube/contracts";
export {
  BASE_CURRENCY_SETTING_KEY,
  SETTING_KEY_PATTERN,
} from "@honocube/contracts";
