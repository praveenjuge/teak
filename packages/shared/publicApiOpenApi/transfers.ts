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
} from "../publicApiSchemas/transfers";
import { pathParameter, zodOperation } from "./fromZod";
import type { OpenApiOperations } from "./operations";

const session = [pathParameter("sessionId")];
const importId = [pathParameter("importId")];
const exportId = [pathParameter("exportId")];

/** Large uploads in parts, imports from other apps, and exports. */
export const transferOperations = {
  prepareMultipartUpload: zodOperation({
    summary: "Start or resume a large upload in parts",
    description:
      "Answers a signed link for each part. The same file (name, size and last change) resumes its upload.",
    security: "session",
    body: PrepareMultipartUploadRequest,
    response: MultipartUploadSession,
  }),
  recordMultipartPart: zodOperation({
    summary: "Record an uploaded part",
    security: "session",
    parameters: session,
    body: RecordPartRequest,
  }),
  completeMultipartUpload: zodOperation({
    summary: "Finish a large upload",
    description: "Answers the uploaded file's key, for `createCard`.",
    security: "session",
    parameters: session,
    response: CompletedUpload,
  }),
  getLatestImport: zodOperation({
    summary: "The latest import and how it's going",
    security: "session",
    response: LatestImport,
  }),
  createImport: zodOperation({
    summary: "Start importing a file from another app",
    security: "session",
    body: CreateImportRequest,
    response: ImportUpload,
  }),
  resumeImport: zodOperation({
    summary: "Resume an import's upload",
    security: "session",
    body: ResumeImportRequest,
    response: ImportUpload,
  }),
  recordImportPart: zodOperation({
    summary: "Record an import's uploaded part",
    security: "session",
    parameters: importId,
    body: RecordPartRequest,
  }),
  completeImport: zodOperation({
    summary: "Finish an import's upload and start importing",
    security: "session",
    parameters: importId,
  }),
  cancelImport: zodOperation({
    summary: "Cancel an import",
    security: "session",
    parameters: importId,
    response: Canceled,
  }),
  getImportReportUrl: zodOperation({
    summary: "A link to an import's report",
    security: "session",
    parameters: importId,
    response: DownloadLink,
  }),
  listImportFailures: zodOperation({
    summary: "Some of the items an import couldn't save",
    security: "session",
    parameters: importId,
    response: ImportFailures,
  }),
  cancelExport: zodOperation({
    summary: "Cancel an export",
    security: "session",
    parameters: exportId,
    response: Canceled,
  }),
  getExportDownloadUrl: zodOperation({
    summary: "A fresh download link for an export",
    security: "session",
    parameters: exportId,
    response: DownloadLink,
    errors: { 404: "NOT_FOUND: no export ready to download" },
  }),
} satisfies OpenApiOperations;
