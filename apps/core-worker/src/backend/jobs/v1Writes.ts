import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import {
  CreateImportRequest,
  PrepareMultipartUploadRequest,
  RecordPartRequest,
  ResumeImportRequest,
} from "@teak/shared/publicApiSchemas/transfers";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { parseInput } from "../reads/v1/appBacked";
import { V1Error, v1Json } from "../reads/v1/envelope";
import { appBackedWrite, noContent } from "../writes/v1/appBacked";

// The `/v1` writes that move files for Teak's apps: large uploads in parts,
// imports and exports, each run by its app function's handler. All are
// `access: "session"`.

const importUpload = (result: unknown) => {
  const { jobId, ...rest } = result as { jobId: string };
  return v1Json(200, { id: jobId, ...rest });
};

const jobOf = (call: V1WriteCall, name: string) => ({
  jobId: call.params[name],
});

export const TRANSFER_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = {
  prepareMultipartUpload: appBackedWrite("fileUploads:prepareMultipartUpload", {
    input: (call) => parseInput(PrepareMultipartUploadRequest, call.body),
  }),
  recordMultipartPart: appBackedWrite("fileUploads:recordMultipartPart", {
    input: (call) => ({
      ...parseInput(RecordPartRequest, call.body),
      sessionId: call.params.sessionId,
    }),
    output: noContent,
  }),
  completeMultipartUpload: appBackedWrite(
    "fileUploads:completeMultipartUpload",
    { input: (call) => ({ sessionId: call.params.sessionId }) }
  ),
  createImport: appBackedWrite("importUpload:createImportUpload", {
    input: (call) => parseInput(CreateImportRequest, call.body),
    output: importUpload,
  }),
  resumeImport: appBackedWrite("importUpload:resumeImportUpload", {
    input: (call) => parseInput(ResumeImportRequest, call.body),
    output: importUpload,
  }),
  recordImportPart: appBackedWrite("dataImport:recordImportPart", {
    input: (call) => ({
      ...parseInput(RecordPartRequest, call.body),
      ...jobOf(call, "importId"),
    }),
    output: noContent,
  }),
  completeImport: appBackedWrite("importUpload:completeImportUpload", {
    input: (call) => jobOf(call, "importId"),
    output: noContent,
  }),
  cancelImport: appBackedWrite("importUpload:cancelImport", {
    input: (call) => jobOf(call, "importId"),
  }),
  getImportReportUrl: appBackedWrite("importUpload:getImportReportUrl", {
    input: (call) => jobOf(call, "importId"),
    output: (url) => v1Json(200, { url }),
  }),
  cancelExport: appBackedWrite("dataExport:cancelExport", {
    input: (call) => jobOf(call, "exportId"),
  }),
  getExportDownloadUrl: appBackedWrite("dataExport:getExportDownloadUrl", {
    input: (call) => jobOf(call, "exportId"),
    output: (link) => {
      if (link === null) {
        throw new V1Error(404, "NOT_FOUND", "No export ready to download");
      }
      return v1Json(200, link);
    },
  }),
};
