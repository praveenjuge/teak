import { Effect } from "effect";
import {
  cancelExport,
  getExportDownloadUrl,
} from "../../workflows/export/vault/app";
import {
  cancelImport,
  completeImportUpload,
  createImportUpload,
  getImportReportUrl,
  resumeImportUpload,
} from "../../workflows/import/vault/app";
import { recordImportPart } from "../../workflows/import/vault/jobs";
import { v1Json } from "../reads/v1/envelope";
import { ok } from "../reads/v1/shape";
import { recordMultipartPart } from "../uploads/multipart";
import {
  accountOf,
  inVault,
  noContent,
  type V1Writes,
} from "../writes/v1/call";

const importUpload = ({ jobId, ...rest }: { jobId: string }) =>
  ok({ id: jobId, ...rest });

export const TRANSFER_V1_WRITES: V1Writes = {
  recordMultipartPart: (call) =>
    Effect.map(
      inVault(call, (ctx) =>
        recordMultipartPart(ctx, {
          ...call.body,
          sessionId: call.params.sessionId,
        })
      ),
      noContent
    ),
  createImport: (call) =>
    Effect.map(createImportUpload(accountOf(call), call.body), importUpload),
  resumeImport: (call) =>
    Effect.map(resumeImportUpload(accountOf(call), call.body), importUpload),
  recordImportPart: (call) =>
    Effect.map(
      inVault(call, (ctx) =>
        recordImportPart(ctx, { ...call.body, jobId: call.params.importId })
      ),
      noContent
    ),
  completeImport: (call) =>
    Effect.map(
      completeImportUpload(accountOf(call), { jobId: call.params.importId }),
      noContent
    ),
  cancelImport: (call) =>
    Effect.map(
      cancelImport(accountOf(call), { jobId: call.params.importId }),
      ok
    ),
  getImportReportUrl: (call) =>
    Effect.map(
      getImportReportUrl(accountOf(call), { jobId: call.params.importId }),
      (url) => v1Json(200, { url })
    ),
  cancelExport: (call) =>
    Effect.map(
      inVault(call, (ctx) =>
        cancelExport(ctx, { jobId: call.params.exportId })
      ),
      ok
    ),
  getExportDownloadUrl: (call) =>
    Effect.map(
      getExportDownloadUrl(accountOf(call), { jobId: call.params.exportId }),
      (link) =>
        link
          ? v1Json(200, link)
          : v1Json(404, {
              code: "NOT_FOUND",
              error: "No export ready to download",
            })
    ),
};
