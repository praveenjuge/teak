/**
 * What a file is, how big it may be and what its preview says. Apart from `fileFormats.ts`
 * because the SDK's declarations ship these types without `effect`.
 */
import { FILES_UPLOAD_MAX_BYTES } from "./files/storage";

export const MAX_FILE_SIZE = FILES_UPLOAD_MAX_BYTES;

export const FILE_KINDS = [
  "archive",
  "audio",
  "design",
  "image",
  "markdown",
  "motion",
  "office",
  "pdf",
  "source",
  "text",
  "tokens",
] as const;

export type FileKind = (typeof FILE_KINDS)[number];

export interface FilePreviewFacts {
  animated?: boolean;
  archiveDirectoryCount?: number;
  archiveFileCount?: number;
  characterCount?: number;
  colorVariableCount?: number;
  compressedBytes?: number;
  headingCount?: number;
  inspectedEntryCount?: number;
  lineCount?: number;
  slideCount?: number;
  uncompressedBytes?: number;
  wordCount?: number;
}
