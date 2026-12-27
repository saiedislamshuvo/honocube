/**
 * @honocube/import — declarative import via defineImport descriptors.
 *
 * The resource declares data and rules; defineImport declares the
 * file shape (flat, nested workbook, dynamic pivot columns,
 * separated values, foreign lookups). The executor receives
 * everything kernel-owned through its request context and writes
 * through the same pipeline as batch.
 */

export {
  createImportPlugin,
  handleImport,
  importRunJobDefinition,
  createImportRunJob,
  IMPORT_RUN_JOB_NAME,
} from "./plugin.js";
export type { ImportRequest, ImportPluginOptions, ImportRunPayload } from "./plugin.js";
export {
  defineImport,
  transformSheetRows,
  importTemplate,
  importErrorsCsv,
  resourceRefName,
  sheetName,
} from "./define.js";
export type {
  ImportColumnConfig,
  ImportDefinition,
  ImportDynamicColumnConfig,
  ImportSheetConfig,
  ImportTemplateSheet,
  TransformedSheet,
} from "./define.js";
export { buildWorkbook, parseWorkbook } from "./xlsx.js";
export type { WorkbookSheet } from "./xlsx.js";
export {
  parseCsv,
  escapeCsvCell,
  serializeCsv,
  generateCsvTemplate,
  downloadCsvFile,
  chunkArray,
  importInChunks,
} from "./csv.js";
export type {
  ParseCsvOptions,
  ParsedCsvResult,
  ImportChunkResult,
  ImportInChunksProgress,
  ImportInChunksOptions,
  ImportInChunksSummary,
} from "./csv.js";
export type { Plugin, PluginContext } from "@honocube/contracts";
