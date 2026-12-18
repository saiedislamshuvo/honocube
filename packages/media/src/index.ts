/**
 * @honocube/media — media asset metadata and bulk ZIP ingest.
 *
 * Port-first: metadata behind MediaAssetStore; binary storage is the
 * kernel's AppStorage port; ZIP extraction runs on fflate.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.6.)
 */

export { createMediaPlugin } from "./plugin.js";
export type { MediaPluginOptions } from "./plugin.js";
export { createMemoryMediaAssetStore, assertSafeMediaUrl, MediaUrlError } from "./store.js";
export type { MediaAsset, MediaAssetStore } from "./store.js";
export {
  getMimeTypeFromFilename,
  extractIdentifierFromFilename,
  decompressDeflateRaw,
  extractZipArchive,
  matchMediaToRecords,
  createMockZipArchive,
} from "./zip-ingest.js";
export type {
  ZipArchiveEntry,
  IngestedMediaEntry,
  IdentifierPattern,
  IdentifierExtractOptions,
  MediaRecordMatch,
  BulkMediaMatchResult,
  BulkMediaIngestOptions,
} from "./zip-ingest.js";
export type { Plugin, PluginContext } from "@honocube/contracts";
