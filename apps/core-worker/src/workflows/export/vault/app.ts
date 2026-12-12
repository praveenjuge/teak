import type { PublicApiOperationId } from "@teak/api/contract";
import { Effect, Exit, Schema } from "effect";
import {
  type AccountWrites,
  accountWrite,
  owner,
} from "../../../backend/account/context";
import { serializeExport } from "../../../backend/account/v1Reads";
import type { V1Write } from "../../../backend/cards/v1/writes";
import {
  DOWNLOAD_URL_TTL_SECONDS,
  exportDownloadLink,
} from "../../../backend/jobs/exports";
import { DocumentId } from "../../../backend/reads/appApi";
import { v1Json } from "../../../backend/reads/v1/envelope";
import { type AppWrites, appWrite } from "../../../backend/writes/appWrite";
import { vaultWrite } from "../../../backend/writes/run";
import { cancelExportJob, startExportJob } from "./jobs";

// Starting, canceling and downloading an export as the apps do
// (`dataExport:startExport|cancelExport|getExportDownloadUrl`) and as
// `/v1` does (`POST /v1/exports`, `publicApi/http/exports.ts`). The latest
// export and `GET /v1/exports/latest` are reads (src/backend/jobs/exports.ts).

export const EXPORT_APP_WRITES: AppWrites = {
  "dataExport:startExport": appWrite(Schema.Struct({}), (ctx) =>
    startExportJob(ctx)
  ),
  "dataExport:cancelExport": appWrite(
    Schema.Struct({ jobId: DocumentId }),
    (ctx, { jobId }) => cancelExportJob(ctx, jobId)
  ),
};

export const EXPORT_ACCOUNT_WRITES: AccountWrites = {
  /** `readExportDownloadUrl`: a link for the advertised 15 minutes, or null. */
  "dataExport:getExportDownloadUrl": accountWrite(
    Schema.Struct({ jobId: DocumentId }),
    (ctx, { jobId }) =>
      Effect.gen(function* () {
        const { teakUserId } = yield* owner(ctx);
        const url = yield* exportDownloadLink(
          { ...ctx.read, teakUserId },
          jobId
        );
        return url ? { url, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS } : null;
      })
  ),
};

/** POST /v1/exports (`handleStartExportRequest`). */
const startExport: V1Write = Effect.fn("v1.startExport")(function* (call) {
  const started = yield* Effect.exit(
    vaultWrite(call.stores, call.prepare, startExportJob)
  );
  if (Exit.isFailure(started)) {
    return v1Json(500, {
      code: "INTERNAL_ERROR",
      error: "Failed to start export",
    });
  }
  const result = started.value;
  if (result.started) {
    return v1Json(202, { job: serializeExport(result.job, null) });
  }
  if (result.reason === "already_active") {
    return v1Json(409, {
      code: "CONFLICT",
      error: "An export is already running",
      job: serializeExport(result.job, null),
    });
  }
  const { quotaResetMs } = result;
  return {
    status: 429,
    body: {
      code: "RATE_LIMITED",
      error: "You can start one export every 7 days",
      retryAt: call.prepare.now + quotaResetMs,
    },
    headers: {
      "Retry-After": String(Math.max(1, Math.ceil(quotaResetMs / 1000))),
    },
  };
});

export const EXPORT_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  { startExport };
