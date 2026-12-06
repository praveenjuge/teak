import { FILES_IMPORT_MODES } from "@teak/files-protocol";
import { z } from "zod";

// What Teak's apps send and get back moving files: large uploads in parts,
// imports from other apps, and exports. All are `access: "session"`.

const fileFacts = {
  fileName: z.string(),
  fileSize: z.number(),
  fileLastModified: z.number().describe("The file's last change (Unix ms)"),
};

const part = z.strictObject({
  partNumber: z.number().int().min(1),
  etag: z.string(),
  size: z.number(),
});

export const PrepareMultipartUploadRequest = z.strictObject({
  ...fileFacts,
  fileType: z.string(),
});

export const MultipartUploadSession = z.object({
  sessionId: z.string(),
  uploadKey: z.string(),
  partSize: z.number().int(),
  partUrls: z.array(
    z.object({ partNumber: z.number().int(), uploadUrl: z.string() })
  ),
  uploadedParts: z.array(z.number().int()),
});

export const RecordPartRequest = part;

export const CompletedUpload = z.object({
  uploadKey: z.string().describe("The file's key, for createCard"),
  etag: z.string(),
  size: z.number(),
});

export const CreateImportRequest = z.strictObject({
  ...fileFacts,
  mode: z.enum(FILES_IMPORT_MODES),
});

export const ResumeImportRequest = z.strictObject(fileFacts);

/** An import's upload: where to send each part, and the parts already in. */
export const ImportUpload = z.object({
  id: z.string(),
  partSize: z.number().int(),
  parts: z.array(z.object({ partNumber: z.number().int(), url: z.string() })),
  uploadedParts: z.array(z.number().int()),
});

export const Canceled = z.object({ canceled: z.boolean() });

/** An import and how far it has got. */
export const Import = z.object({
  id: z.string(),
  mode: z.enum(FILES_IMPORT_MODES),
  status: z.enum([
    "uploading",
    "queued",
    "parsing",
    "importing",
    "completed",
    "failed",
    "canceled",
  ]),
  phase: z.string(),
  ...fileFacts,
  parsedCount: z.number().int(),
  processedCount: z.number().int(),
  createdCount: z.number().int(),
  skippedCount: z.number().int(),
  failedCount: z.number().int(),
  failureClass: z.string().optional().describe("Why a failed import stopped"),
  reportAvailable: z
    .boolean()
    .describe("A report of the items that failed can be downloaded"),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().optional(),
});

export const LatestImport = z.object({ import: Import.nullable() });

export const ImportFailures = z.object({
  items: z.array(
    z.object({
      sourceIndex: z.number().int(),
      item: z.string(),
      reason: z.string(),
    })
  ),
});

export const DownloadLink = z.object({
  url: z.string(),
  expiresInSeconds: z.number().optional(),
});
