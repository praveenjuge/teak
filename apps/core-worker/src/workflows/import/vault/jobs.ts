import type { Doc } from "@teak/api/appApi/model";
import { Effect } from "effect";
import type { ReadError } from "../../../backend/reads/appApi";
import {
  decodePageCursor,
  lastPage,
  nextPage,
} from "../../../backend/reads/pagination";
import {
  recordSessionPart,
  type SessionDoc,
} from "../../../backend/uploads/multipart";
import {
  fileUploadSessions,
  importJobItems,
  importJobs,
} from "../../../backend/vault/schema";
import { vaultRows } from "../../../backend/vault/vaultSql";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import {
  insertDispatch,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { importInstanceId } from "../../../protocol";
import { uuidUnsafe } from "../../../services/crypto";
import {
  ACTIVE_IMPORT_STATUSES,
  IMPORT_PART_BYTES,
  IMPORT_UPLOAD_TTL_MS,
  importStagedPartKeys,
  importUserKeyPrefix,
  isActiveImport,
} from "./constants";

export type ImportJobDoc = Doc<"importJobs">;
type ImportItemDoc = Doc<"importJobItems">;
type ImportMode = ImportJobDoc["mode"];

export const CLEANUP_IMPORT_KIND = "cleanupImport";

export const assertAccountNotDeleting = Effect.fnUntraced(function* (
  ctx: WriteContext
) {
  if (ctx.account.deleting) {
    return yield* Effect.fail(
      refuse(
        "ACCOUNT_DELETION_IN_PROGRESS",
        "Account deletion is already in progress"
      )
    );
  }
});

export const importSession = Effect.fnUntraced(function* (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): Effect.fn.Return<SessionDoc | null> {
  return (
    (yield* ctx.docs.all<SessionDoc>(
      fileUploadSessions,
      ctx.docs.sql`WHERE import_job_id = ${jobId} LIMIT 1`
    ))[0] ?? null
  );
});

const dropImportSession = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  const session = yield* importSession(ctx, jobId);
  if (session) {
    yield* ctx.docs.delete(fileUploadSessions, session._id);
  }
});

export const readImportJob = (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): Effect.Effect<ImportJobDoc | null> =>
  ctx.docs.get<ImportJobDoc>(importJobs, jobId);

const newestJob = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<ImportJobDoc | null> {
  return (
    (yield* ctx.docs.all<ImportJobDoc>(
      importJobs,
      ctx.docs
        .sql`ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT 1`
    ))[0] ?? null
  );
});

const newestWithStatus = Effect.fnUntraced(function* (
  ctx: WriteContext,
  status: string
): Effect.fn.Return<ImportJobDoc | null> {
  return (
    (yield* ctx.docs.all<ImportJobDoc>(
      importJobs,
      ctx.docs
        .sql`WHERE status = ${status} ORDER BY creation_time DESC, id DESC LIMIT 1`
    ))[0] ?? null
  );
});

const PHASE_BY_END = {
  canceled: "Import canceled",
  completed: "Import complete",
  failed: "Import failed",
} as const;

export type ImportEnd = keyof typeof PHASE_BY_END;

export const finishImportJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    failureClass,
    jobId,
    reportKey,
    status,
  }: {
    failureClass?: string;
    jobId: string;
    reportKey?: string;
    status: ImportEnd;
  }
): Effect.fn.Return<void, ReadError> {
  if (!(yield* readImportJob(ctx, jobId))) {
    return yield* Effect.die(new Error("Import job not found"));
  }
  yield* assertAccountNotDeleting(ctx);
  yield* ctx.docs.patch(importJobs, jobId, {
    status,
    phase: PHASE_BY_END[status],
    reportKey,
    failureClass,
    completionClaim: undefined,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  yield* dropImportSession(ctx, jobId);
});

export const queueImportWorkflow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
): Effect.fn.Return<string> {
  const instanceId = importInstanceId(jobId);
  yield* insertDispatch(ctx, {
    instanceId,
    key: `import:${jobId}`,
    kind: "import",
    params: { jobId },
  });
  return instanceId;
});

export const reserveJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    fileLastModified: number;
    fileName: string;
    fileSize: number;
    fileType: string;
    mode: ImportMode;
    sourceKey: string;
    uploadId: string;
  }
): Effect.fn.Return<string, ReadError> {
  yield* assertAccountNotDeleting(ctx);
  const previous = yield* newestJob(ctx);
  for (const status of ACTIVE_IMPORT_STATUSES) {
    if (yield* newestWithStatus(ctx, status)) {
      return yield* Effect.fail(
        refuse("IMPORT_ACTIVE", "An import is already active")
      );
    }
  }
  const { fileLastModified, fileName, fileSize, fileType, mode, sourceKey } =
    args;
  const jobId = yield* ctx.docs.insert(importJobs, {
    mode,
    fileName,
    fileSize,
    fileLastModified,
    sourceKey,
    status: "uploading",
    phase: "Uploading",
    cancelRequested: false,
    parsedCount: 0,
    processedCount: 0,
    createdCount: 0,
    skippedCount: 0,
    failedCount: 0,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  yield* ctx.docs.insert(fileUploadSessions, {
    importJobId: jobId,
    sourceKey,
    uploadId: args.uploadId,
    fileName,
    fileSize,
    fileType,
    fileLastModified,
    partSize: IMPORT_PART_BYTES,
    parts: [],
    status: "uploading",
    expiresAt: ctx.now + IMPORT_UPLOAD_TTL_MS,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  if (previous && !isActiveImport(previous.status)) {
    yield* insertDispatch(ctx, {
      key: `importCleanup:${previous._id}`,
      kind: CLEANUP_IMPORT_KIND,
      params: { jobId: previous._id },
    });
  }
  return jobId;
});

export const uploadingImport = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
): Effect.fn.Return<{ job: ImportJobDoc; session: SessionDoc } | null> {
  const job = yield* readImportJob(ctx, jobId);
  if (job?.status !== "uploading") {
    return null;
  }
  const session = yield* importSession(ctx, jobId);
  return session ? { job, session } : null;
});

export const recordImportPart = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: { etag: string; jobId: string; partNumber: number; size: number }
): Effect.fn.Return<null, ReadError> {
  const upload = yield* uploadingImport(ctx, args.jobId);
  if (!upload || upload.session.expiresAt <= ctx.now) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Import upload not found"));
  }
  yield* recordSessionPart(ctx, upload.session, {
    ...args,
    etag: args.etag.replace(/^"(.*)"$/u, "$1"),
  });
  return null;
});

export const markCancelRequested = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
): Effect.fn.Return<
  { active: boolean; sourceKey: string; uploadId?: string },
  ReadError
> {
  yield* assertAccountNotDeleting(ctx);
  const job = yield* readImportJob(ctx, jobId);
  if (!job) {
    return yield* Effect.die(new Error("Import job not found"));
  }
  if (!isActiveImport(job.status)) {
    return { sourceKey: job.sourceKey, active: false };
  }
  yield* ctx.docs.patch(importJobs, jobId, {
    cancelRequested: true,
    phase: "Canceling import",
    updatedAt: ctx.now,
  });
  const uploadId = (yield* importSession(ctx, jobId))?.uploadId;
  return {
    ...(uploadId ? { uploadId } : {}),
    sourceKey: job.sourceKey,
    active: true,
  };
});

export const findUploadForUser = (
  ctx: WriteContext
): Effect.Effect<ImportJobDoc | null> => newestWithStatus(ctx, "uploading");

const COMPLETION_CLAIM_MS = 10 * 60 * 1000;

const holdsClaim = (job: ImportJobDoc, token: string, now: number) =>
  job.status === "uploading" &&
  job.completionClaim?.token === token &&
  job.completionClaim.expiresAt > now;

export const claimCompletion = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { jobId, uploadId }: { jobId: string; uploadId: string }
): Effect.fn.Return<string, ReadError> {
  const job = yield* readImportJob(ctx, jobId);
  const session = yield* importSession(ctx, jobId);
  if (
    job?.status !== "uploading" ||
    session?.uploadId !== uploadId ||
    job.cancelRequested
  ) {
    return yield* Effect.die(new Error("Import upload not found"));
  }
  yield* assertAccountNotDeleting(ctx);
  if (session.expiresAt <= ctx.now) {
    return yield* Effect.fail(
      refuse("UPLOAD_EXPIRED", "This upload has expired")
    );
  }
  if ((job.completionClaim?.expiresAt ?? 0) > ctx.now) {
    return yield* Effect.fail(
      refuse("UPLOAD_COMPLETING", "This import is already being completed")
    );
  }
  const token = uuidUnsafe();
  yield* ctx.docs.patch(importJobs, jobId, {
    completionClaim: { token, expiresAt: ctx.now + COMPLETION_CLAIM_MS },
    updatedAt: ctx.now,
  });
  return token;
});

export const holdsCompletionClaim = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  token: string
): Effect.fn.Return<boolean> {
  const job = yield* readImportJob(ctx, jobId);
  return job ? holdsClaim(job, token, ctx.now) : false;
});

export const releaseCompletionClaim = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  token: string
): Effect.fn.Return<null> {
  const job = yield* readImportJob(ctx, jobId);
  if (job?.completionClaim?.token === token) {
    yield* ctx.docs.patch(importJobs, jobId, { completionClaim: undefined });
  }
  return null;
});

export const markQueued = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  claim?: string
): Effect.fn.Return<null, ReadError> {
  const job = yield* readImportJob(ctx, jobId);
  if (!job || job.cancelRequested) {
    return yield* Effect.die(new Error("Import was canceled"));
  }
  const claimable =
    claim === undefined
      ? job.status === "uploading" &&
        (job.completionClaim?.expiresAt ?? 0) <= ctx.now
      : holdsClaim(job, claim, ctx.now);
  if (!claimable) {
    return yield* Effect.die(
      new Error("Import upload is no longer being completed")
    );
  }
  yield* assertAccountNotDeleting(ctx);
  const workflowId = yield* queueImportWorkflow(ctx, jobId);
  yield* ctx.docs.patch(importJobs, jobId, {
    status: "queued",
    phase: "Waiting to parse",
    completionClaim: undefined,
    stagedItems: { pages: 0, parts: 0, cursor: 0, part: 1, offset: 0 },
    workflowId,
    updatedAt: ctx.now,
  });
  yield* dropImportSession(ctx, jobId);
  return null;
});

export const setPhase = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    jobId,
    phase,
    status,
  }: { jobId: string; phase: string; status: "importing" | "parsing" }
): Effect.fn.Return<{ canceled: boolean }, ReadError> {
  const job = yield* readImportJob(ctx, jobId);
  if (!job) {
    return yield* Effect.die(new Error("Import job not found"));
  }
  yield* assertAccountNotDeleting(ctx);
  if (job.cancelRequested) {
    return { canceled: true };
  }
  yield* ctx.docs.patch(importJobs, jobId, {
    status,
    phase,
    startedAt: job.startedAt ?? ctx.now,
    updatedAt: ctx.now,
  });
  return { canceled: false };
});

export const bindSourceVersion = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { jobId, sourceEtag }: { jobId: string; sourceEtag: string }
): Effect.fn.Return<string> {
  const job = yield* readImportJob(ctx, jobId);
  if (!job) {
    return yield* Effect.die(new Error("missing_job"));
  }
  if (!sourceEtag || sourceEtag.length > 255) {
    return yield* Effect.die(new Error("invalid_source_etag"));
  }
  if (job.sourceEtag && job.sourceEtag !== sourceEtag) {
    return yield* Effect.die(new Error("source_changed"));
  }
  if (!job.sourceEtag) {
    yield* ctx.docs.patch(importJobs, jobId, { sourceEtag });
  }
  return sourceEtag;
});

export const getWorkflowJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  const job = yield* readImportJob(ctx, jobId);
  if (!job) {
    return null;
  }
  return {
    userId: ctx.teakUserId,
    mode: job.mode,
    status: job.status,
    sourceKey: job.sourceKey,
    ...(job.sourceEtag ? { sourceEtag: job.sourceEtag } : {}),
    fileSize: job.fileSize,
    cancelRequested: job.cancelRequested === true,
    createdCount: job.createdCount,
    skippedCount: job.skippedCount,
    failedCount: job.failedCount,
    userKeyPrefix: importUserKeyPrefix(ctx.env, ctx.teakUserId),
    ...(job.stagedItems ? { stagedItems: job.stagedItems } : {}),
  };
});

interface ItemPosition {
  creationTime: number;
  id: string;
  sourceIndex: number;
}

const isItemPosition = (value: unknown): value is ItemPosition => {
  const position = value as Partial<ItemPosition> | null;
  return (
    typeof position?.sourceIndex === "number" &&
    typeof position.creationTime === "number" &&
    typeof position.id === "string"
  );
};

export const getFailureReportRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cursor,
    jobId,
    limit,
  }: { cursor: string | null; jobId: string; limit: number }
) {
  const after = yield* decodePageCursor(cursor, isItemPosition);
  if (after === "end") {
    return lastPage<ImportItemDoc>([]);
  }
  const numItems = Math.max(1, Math.floor(limit));
  const rows = yield* ctx.docs.all<ImportItemDoc>(
    importJobItems,
    ctx.docs
      .sql`WHERE job_id = ${jobId} AND status = ${"failed"} ${after ? ctx.docs.sql`AND (source_index > ${after.sourceIndex} OR (source_index = ${after.sourceIndex} AND (creation_time > ${after.creationTime} OR creation_time = ${after.creationTime} AND id > ${after.id})))` : ctx.docs.sql``} ORDER BY source_index, creation_time, id LIMIT ${numItems + 1}`
  );
  if (rows.length <= numItems) {
    return lastPage(rows);
  }
  const page = rows.slice(0, numItems);
  const last = page.at(-1) as ImportItemDoc;
  return nextPage(page, {
    creationTime: last._creationTime,
    id: last._id,
    sourceIndex: last.sourceIndex,
  });
});

export const findExpiredUploads = (
  ctx: WriteContext,
  limit: number
): Effect.Effect<{ _id: string; sourceKey: string; uploadId: string }[]> =>
  ctx.docs
    .all<SessionDoc>(
      fileUploadSessions,
      ctx.docs
        .sql`WHERE import_job_id IS NOT NULL AND expires_at < ${ctx.now} ORDER BY expires_at, creation_time LIMIT ${limit}`
    )
    .pipe(
      Effect.flatMap(
        Effect.forEach(
          Effect.fnUntraced(function* (session) {
            const job = yield* readImportJob(
              ctx,
              session.importJobId as string
            );
            return job &&
              job.status === "uploading" &&
              (job.completionClaim?.expiresAt ?? 0) <= ctx.now
              ? [
                  {
                    _id: job._id,
                    sourceKey: session.sourceKey,
                    uploadId: session.uploadId,
                  },
                ]
              : [];
          })
        )
      ),
      Effect.map((found) => found.flat())
    );

export const expireAbandonedUpload = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
): Effect.fn.Return<boolean, ReadError> {
  const job = yield* readImportJob(ctx, jobId);
  const expiresAt = (yield* importSession(ctx, jobId))?.expiresAt;
  if (
    job?.status !== "uploading" ||
    !expiresAt ||
    expiresAt >= ctx.now ||
    (job.completionClaim?.expiresAt ?? 0) > ctx.now
  ) {
    return false;
  }
  yield* assertAccountNotDeleting(ctx);
  yield* queueObjectDeletion(ctx, job.sourceKey);
  yield* ctx.docs.patch(importJobs, jobId, {
    status: "failed",
    phase: "Import failed",
    failureClass: "upload_expired",
    completionClaim: undefined,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  yield* dropImportSession(ctx, jobId);
  return true;
});

export const queueImportJobObjects = Effect.fnUntraced(function* (
  ctx: WriteContext,
  job: ImportJobDoc
) {
  yield* queueObjectDeletion(ctx, [
    job.sourceKey,
    job.reportKey,
    ...importStagedPartKeys(
      importUserKeyPrefix(ctx.env, ctx.teakUserId),
      job._id,
      job.stagedItems
    ),
  ]);
  const unclaimed = (yield* ctx.docs.all<ImportItemDoc>(
    importJobItems,
    ctx.docs.sql`WHERE job_id = ${job._id}`
  )).flatMap((item) =>
    item.status !== "created" && item.extractedFileKey
      ? [item.extractedFileKey]
      : []
  );
  yield* queueObjectDeletion(ctx, unclaimed);
});

export const deleteItemsPage = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  limit: number
): Effect.fn.Return<number, ReadError> {
  if (yield* readImportJob(ctx, jobId)) {
    yield* assertAccountNotDeleting(ctx);
  }
  const items = yield* vaultRows<{ id: string }>(
    ctx.vault.sql<{
      id: string;
    }>`SELECT id FROM import_job_items WHERE job_id = ${jobId} ORDER BY source_index, creation_time LIMIT ${limit}`
  );
  for (const item of items) {
    yield* assertAccountNotDeleting(ctx);
    yield* ctx.docs.delete(importJobItems, item.id);
  }
  return items.length;
});

export const deleteImportJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
): Effect.fn.Return<null, ReadError> {
  if (yield* readImportJob(ctx, jobId)) {
    yield* assertAccountNotDeleting(ctx);
    yield* ctx.docs.delete(importJobs, jobId);
  }
  return null;
});
