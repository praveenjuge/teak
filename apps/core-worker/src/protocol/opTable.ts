import type { FilesVisualStylesDecisionResult } from "@teak/shared/files/decisions";
import type { FilesImageMetadataResult } from "./metadata";

/** One object, by its key. */
export interface FilesObjectKeyParams {
  key: string;
}

/** One stored object, by its source key. */
export interface FilesSourceKeyParams {
  sourceKey: string;
}

export interface FilesStoredObject {
  etag: string;
  key: string;
  size: number;
}

export interface FilesCreateMultipartParams {
  contentType?: string;
  key: string;
}

export interface FilesCompleteMultipartParams {
  expectedSize: number;
  key: string;
  parts: Array<{ etag: string; partNumber: number }>;
  uploadId: string;
}

export type FilesHeadObjectResult =
  | { exists: false }
  | { contentType?: string; etag: string; exists: true; size: number };

export interface FilesListObjectsParams {
  cursor?: string | null;
  /** 1 to 1000. */
  limit?: number;
  /** Starts with one of `FILES_USER_KEY_ROOTS`. */
  prefix: string;
}

export interface FilesListObjectsResult {
  cursor: string | null;
  objects: Array<{ key: string; lastModified: number; size: number }>;
  truncated: boolean;
}

export interface FilesCleanupPendingUploadsParams {
  cursor?: string | null;
  /** One of `FILES_USER_KEY_ROOTS`. */
  prefix: string;
}

export interface FilesCleanupPendingUploadsResult {
  cursor: string | null;
  deleted: number;
  pages: number;
}

export interface FilesFinalizeUploadParams {
  destinationKey: string;
  expectedEtag?: string;
  expectedSize?: number;
  /** Also return the object as UTF-8 text. */
  readText?: boolean;
  sourceKey: string;
}

export interface FilesFinalizeUploadResult {
  content?: string;
  destinationKey: string;
  sourceEtag: string;
  storedEtag: string;
  storedFileSize: number;
  storedMimeType?: string;
}

export interface FilesExifFacts {
  exposureTime?: number;
  fNumber?: number;
  focalLength?: number;
  iso?: number;
  make?: string;
  model?: string;
  /** The camera's clock time as epoch ms, read as if that clock were UTC. */
  takenAtClock?: number;
  /** Minutes east of UTC from the EXIF offset, when the camera recorded one. */
  takenAtOffset?: number;
}

export interface FilesImageAnalysisResult {
  exif?: FilesExifFacts;
  height: number;
  palette: string[];
  width: number;
}

export interface FilesImageMetadataParams {
  sourceKey: string;
  title?: string;
  /** Also decide the image's visual styles. */
  visualStyles?: boolean;
}

export interface FilesImageMetadataOpResult extends FilesImageMetadataResult {
  visualStyles?: FilesVisualStylesDecisionResult;
}

export interface FilesTextMetadataParams {
  prompt: string;
}

export interface FilesPdfOcrParams {
  /** 1 to `FILES_PDF_OCR_MAX_PAGES`, which it defaults to. */
  maxPages?: number;
  sourceKey: string;
}

export interface FilesBuildExportParams {
  artifactKey: string;
  fileName: string;
  manifestKey: string;
}

export interface FilesBuildExportResult {
  artifactBytes: number;
  filesIncluded: number;
  filesOmitted: number;
  omittedPaths: string[];
}

export interface FilesImportFileEntry {
  contentType?: string;
  destinationKey: string;
  path: string;
}

export interface FilesExtractImportFilesParams {
  archiveKey: string;
  /** At most 50. */
  entries: FilesImportFileEntry[];
  sourceEtag?: string;
}

export type FilesExtractImportFilesResult = Array<{
  bytes: number;
  destinationKey: string;
  path: string;
}>;

/**
 * The user an op's Workers AI calls are counted against. Any op may carry
 * it beside its own params; the Worker takes it off before the op reads
 * them.
 */
export interface FilesAiUsageAttribution {
  aiUsage?: { userId: string };
}
