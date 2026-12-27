/**
 * @honocube/media — media assets: metadata, real uploads, ZIP ingest.
 *
 * Port-first: metadata behind MediaAssetStore; binary storage behind
 * the StorageAdapter contract (S3/R2 presigned, local disk, memory);
 * ZIP extraction runs on fflate.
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
export { createS3Storage, createR2Storage, createLocalStorage, createMemoryStorage } from "./storage.js";
export type { S3StorageOptions, R2StorageOptions, LocalStorageOptions } from "./storage.js";
export type { Plugin, PluginContext, StorageAdapter } from "@honocube/contracts";
