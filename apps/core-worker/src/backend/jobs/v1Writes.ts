import type { PublicApiOperationId } from "@teak/api/contract";
import {
  CreateImportRequest,
  PrepareMultipartUploadRequest,
  RecordPartRequest,
  ResumeImportRequest,
} from "@teak/api/schemas/transfers";
import { Effect } from "effect";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { decodeInput } from "../reads/v1/appBacked";
import { v1Json } from "../reads/v1/envelope";
import { appBackedWrite, noContent } from "../writes/v1/appBacked";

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
    input: (call) => decodeInput(PrepareMultipartUploadRequest, call.body),
  }),
  recordMultipartPart: appBackedWrite("fileUploads:recordMultipartPart", {
    input: (call) =>
      Effect.map(decodeInput(RecordPartRequest, call.body), (part) => ({
        ...part,
        sessionId: call.params.sessionId,
      })),
    output: noContent,
  }),
  completeMultipartUpload: appBackedWrite(
    "fileUploads:completeMultipartUpload",
    { input: (call) => ({ sessionId: call.params.sessionId }) }
  ),
  createImport: appBackedWrite("importUpload:createImportUpload", {
    input: (call) => decodeInput(CreateImportRequest, call.body),
    output: importUpload,
  }),
  resumeImport: appBackedWrite("importUpload:resumeImportUpload", {
    input: (call) => decodeInput(ResumeImportRequest, call.body),
    output: importUpload,
  }),
  recordImportPart: appBackedWrite("dataImport:recordImportPart", {
    input: (call) =>
      Effect.map(decodeInput(RecordPartRequest, call.body), (part) => ({
        ...part,
        ...jobOf(call, "importId"),
      })),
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
        return v1Json(404, {
          code: "NOT_FOUND",
          error: "No export ready to download",
        });
      }
      return v1Json(200, link);
    },
  }),
};
