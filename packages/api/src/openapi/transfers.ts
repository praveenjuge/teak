import {
  Canceled,
  CompletedUpload,
  CreateImportRequest,
  DownloadLink,
  ImportFailures,
  ImportUpload,
  LatestImport,
  MultipartUploadSession,
  PrepareMultipartUploadRequest,
  RecordPartRequest,
  ResumeImportRequest,
} from "../schemas/transfers";
import type { ApiOperations } from "./build";

/** Large uploads in parts, imports from other apps, and exports. */
export const transferOperations = {
  prepareMultipartUpload: {
    summary: "Start or resume a large upload in parts",
    description:
      "Answers a signed link for each part. The same file (name, size and last change) resumes its upload. Send `card` and Teak makes the card when the upload finishes. A `cardId` in the answer means this save already has its card, with nothing left to upload.",
    security: "session",
    body: PrepareMultipartUploadRequest,
    response: MultipartUploadSession,
  },
  recordMultipartPart: {
    summary: "Record an uploaded part",
    security: "session",
    body: RecordPartRequest,
  },
  completeMultipartUpload: {
    summary: "Finish a large upload",
    description:
      "Answers the uploaded file's key, and the card made from it when the upload was started with `card`. Without a `cardId`, make the card with `createCard`.",
    security: "session",
    response: CompletedUpload,
  },
  getLatestImport: {
    summary: "The latest import and how it's going",
    security: "session",
    response: LatestImport,
  },
  createImport: {
    summary: "Start importing a file from another app",
    security: "session",
    body: CreateImportRequest,
    response: ImportUpload,
  },
  resumeImport: {
    summary: "Resume an import's upload",
    security: "session",
    body: ResumeImportRequest,
    response: ImportUpload,
  },
  recordImportPart: {
    summary: "Record an import's uploaded part",
    security: "session",
    body: RecordPartRequest,
  },
  completeImport: {
    summary: "Finish an import's upload and start importing",
    security: "session",
  },
  cancelImport: {
    summary: "Cancel an import",
    security: "session",
    response: Canceled,
  },
  getImportReportUrl: {
    summary: "A link to an import's report",
    security: "session",
    response: DownloadLink,
  },
  listImportFailures: {
    summary: "Some of the items an import couldn't save",
    security: "session",
    response: ImportFailures,
  },
  cancelExport: {
    summary: "Cancel an export",
    security: "session",
    response: Canceled,
  },
  getExportDownloadUrl: {
    summary: "A fresh download link for an export",
    security: "session",
    response: DownloadLink,
    errors: { 404: "NOT_FOUND: no export ready to download" },
  },
} satisfies ApiOperations;
