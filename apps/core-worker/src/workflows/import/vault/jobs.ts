import type { Doc } from "@teak/shared/model";
import { and, asc, desc, eq, gt, isNotNull, lt, or } from "drizzle-orm";
import {
  recordSessionPart,
  type SessionDoc,
} from "../../../backend/background/uploads/multipart";
import {
  decodePageCursor,
  lastPage,
  nextPage,
} from "../../../backend/reads/pagination";
import {
  fileUploadSessions,
  importJobItems,
  importJobs,
} from "../../../backend/vault/schema";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import {
  insertDispatch,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { importInstanceId } from "../../../protocol";
import {
  ACTIVE_IMPORT_STATUSES,
  IMPORT_PART_BYTES,
  IMPORT_UPLOAD_TTL_MS,
  importStagedPartKeys,
  importUserKeyPrefix,
  isActiveImport,
} from "./constants";

// An import job's life in the vault (`dataImport.ts`,
// `import/workflowRun.ts`, `import/sourceVersion.ts`): reserving it, its
// upload's parts and completion, queueing its Workflow, its phases and its
// end, and the reads the Workflow and the cleanups make. The source uploads
// in parts through a file upload session that names the job
// (`importSession`), which goes once the upload is in or the job ends. The
// app functions
// (app.ts) and the Workflow's vault methods (rpc.ts) call these
// inside a vault write.

export type ImportJobDoc = Doc<"importJobs">;
type ImportItemDoc = Doc<"importJobItems">;
type ImportMode = ImportJobDoc["mode"];

/** The backend outbox kind that cleans up a finished job (`cleanupImportJob`). */
export const CLEANUP_IMPORT_KIND = "cleanupImport";

/** `assertAccountNotDeleting`. */
export const assertAccountNotDeleting = (ctx: WriteContext) => {
  if (ctx.account.deleting) {
    throw refuse(
      "ACCOUNT_DELETION_IN_PROGRESS",
      "Account deletion is already in progress"
    );
  }
};

/** The job's upload session, while its source is uploading. */
export const importSession = (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): SessionDoc | null =>
  ctx.docs.decode<SessionDoc>(
    fileUploadSessions,
    ctx.docs
      .select(fileUploadSessions)
      .where(eq(fileUploadSessions.importJobId, jobId))
      .limit(1)
      .values()
  )[0] ?? null;

/** Ends the job's upload session, if it has one. */
const dropImportSession = (ctx: WriteContext, jobId: string) => {
  const session = importSession(ctx, jobId);
  if (session) {
    ctx.docs.delete(fileUploadSessions, session._id);
  }
};

/** `ctx.db.get(jobId)`. */
export const readImportJob = (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): ImportJobDoc | null => ctx.docs.get<ImportJobDoc>(importJobs, jobId);

const newestJob = (ctx: WriteContext): ImportJobDoc | null =>
  ctx.docs.decode<ImportJobDoc>(
    importJobs,
    ctx.docs
      .select(importJobs)
      .orderBy(
        desc(importJobs.createdAt),
        desc(importJobs.creationTime),
        desc(importJobs.id)
      )
      .limit(1)
      .values()
  )[0] ?? null;

/** The newest job in `status` (`by_user_status`, newest first). */
const newestWithStatus = (
  ctx: WriteContext,
  status: string
): ImportJobDoc | null =>
  ctx.docs.decode<ImportJobDoc>(
    importJobs,
    ctx.docs
      .select(importJobs)
      .where(eq(importJobs.status, status))
      .orderBy(desc(importJobs.creationTime), desc(importJobs.id))
      .limit(1)
      .values()
  )[0] ?? null;

const PHASE_BY_END = {
  canceled: "Import canceled",
  completed: "Import complete",
  failed: "Import failed",
} as const;

export type ImportEnd = keyof typeof PHASE_BY_END;

/** `finishImportJob`: the job ends, its upload session gone. */
export const finishImportJob = (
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
): void => {
  if (!readImportJob(ctx, jobId)) {
    throw new Error("Import job not found");
  }
  assertAccountNotDeleting(ctx);
  ctx.docs.patch(importJobs, jobId, {
    status,
    phase: PHASE_BY_END[status],
    reportKey,
    failureClass,
    completionClaim: undefined,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  dropImportSession(ctx, jobId);
};

/** `queueImportWorkflow`: records the job's Workflow run in the outbox. */
export const queueImportWorkflow = (
  ctx: WriteContext,
  jobId: string
): string => {
  const instanceId = importInstanceId(jobId);
  insertDispatch(ctx, {
    instanceId,
    key: `import:${jobId}`,
    kind: "import",
    params: { jobId },
  });
  return instanceId;
};

/**
 * `reserveJob`: a new job and its upload session, refused while another
 * job is active. The job before it is cleaned up afterwards
 * (`cleanupImportJob`).
 */
export const reserveJob = (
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
): string => {
  assertAccountNotDeleting(ctx);
  const previous = newestJob(ctx);
  for (const status of ACTIVE_IMPORT_STATUSES) {
    if (newestWithStatus(ctx, status)) {
      throw refuse("IMPORT_ACTIVE", "An import is already active");
    }
  }
  const { fileLastModified, fileName, fileSize, fileType, mode, sourceKey } =
    args;
  const jobId = ctx.docs.insert(importJobs, {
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
  ctx.docs.insert(fileUploadSessions, {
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
    insertDispatch(ctx, {
      key: `importCleanup:${previous._id}`,
      kind: CLEANUP_IMPORT_KIND,
      params: { jobId: previous._id },
    });
  }
  return jobId;
};

/** The job, while its source is uploading, and its upload session. */
export const uploadingImport = (
  ctx: WriteContext,
  jobId: string
): { job: ImportJobDoc; session: SessionDoc } | null => {
  const job = readImportJob(ctx, jobId);
  if (job?.status !== "uploading") {
    return null;
  }
  const session = importSession(ctx, jobId);
  return session ? { job, session } : null;
};

/** `recordImportPart`: one uploaded part, replacing a retried one. */
export const recordImportPart = (
  ctx: WriteContext,
  args: { etag: string; jobId: string; partNumber: number; size: number }
): null => {
  const upload = uploadingImport(ctx, args.jobId);
  if (!upload || upload.session.expiresAt <= ctx.now) {
    throw refuse("NOT_FOUND", "Import upload not found");
  }
  recordSessionPart(ctx, upload.session, {
    ...args,
    etag: args.etag.replace(/^"(.*)"$/u, "$1"),
  });
  return null;
};

/** `markCancelRequested`: what `cancelImport` must abort, if anything. */
export const markCancelRequested = (
  ctx: WriteContext,
  jobId: string
): { active: boolean; sourceKey: string; uploadId?: string } => {
  assertAccountNotDeleting(ctx);
  const job = readImportJob(ctx, jobId);
  if (!job) {
    throw new Error("Import job not found");
  }
  if (!isActiveImport(job.status)) {
    return { sourceKey: job.sourceKey, active: false };
  }
  ctx.docs.patch(importJobs, jobId, {
    cancelRequested: true,
    phase: "Canceling import",
    updatedAt: ctx.now,
  });
  const uploadId = importSession(ctx, jobId)?.uploadId;
  return {
    ...(uploadId ? { uploadId } : {}),
    sourceKey: job.sourceKey,
    active: true,
  };
};

/** `findUploadForUser`: the newest job still uploading. */
export const findUploadForUser = (ctx: WriteContext): ImportJobDoc | null =>
  newestWithStatus(ctx, "uploading");

/** Outlasts the longest call, so a live claim always has a running owner. */
const COMPLETION_CLAIM_MS = 10 * 60 * 1000;

const holdsClaim = (job: ImportJobDoc, token: string, now: number) =>
  job.status === "uploading" &&
  job.completionClaim?.token === token &&
  job.completionClaim.expiresAt > now;

/**
 * `claimCompletion`: held by the call finishing the upload, so a second
 * call can't queue the job twice or delete the source under it.
 */
export const claimCompletion = (
  ctx: WriteContext,
  { jobId, uploadId }: { jobId: string; uploadId: string }
): string => {
  const job = readImportJob(ctx, jobId);
  const session = importSession(ctx, jobId);
  if (
    job?.status !== "uploading" ||
    session?.uploadId !== uploadId ||
    job.cancelRequested
  ) {
    throw new Error("Import upload not found");
  }
  assertAccountNotDeleting(ctx);
  if (session.expiresAt <= ctx.now) {
    throw refuse("UPLOAD_EXPIRED", "This upload has expired");
  }
  if ((job.completionClaim?.expiresAt ?? 0) > ctx.now) {
    throw refuse("UPLOAD_COMPLETING", "This import is already being completed");
  }
  const token = crypto.randomUUID();
  ctx.docs.patch(importJobs, jobId, {
    completionClaim: { token, expiresAt: ctx.now + COMPLETION_CLAIM_MS },
    updatedAt: ctx.now,
  });
  return token;
};

/** `holdsCompletionClaim`. */
export const holdsCompletionClaim = (
  ctx: WriteContext,
  jobId: string,
  token: string
): boolean => {
  const job = readImportJob(ctx, jobId);
  return job ? holdsClaim(job, token, ctx.now) : false;
};

/** `releaseCompletionClaim`. */
export const releaseCompletionClaim = (
  ctx: WriteContext,
  jobId: string,
  token: string
): null => {
  const job = readImportJob(ctx, jobId);
  if (job?.completionClaim?.token === token) {
    ctx.docs.patch(importJobs, jobId, { completionClaim: undefined });
  }
  return null;
};

/** `markQueued`: the upload is in; the job waits for its Workflow. */
export const markQueued = (
  ctx: WriteContext,
  jobId: string,
  claim?: string
): null => {
  const job = readImportJob(ctx, jobId);
  if (!job || job.cancelRequested) {
    throw new Error("Import was canceled");
  }
  const claimable =
    claim === undefined
      ? job.status === "uploading" &&
        (job.completionClaim?.expiresAt ?? 0) <= ctx.now
      : holdsClaim(job, claim, ctx.now);
  if (!claimable) {
    throw new Error("Import upload is no longer being completed");
  }
  assertAccountNotDeleting(ctx);
  const workflowId = queueImportWorkflow(ctx, jobId);
  ctx.docs.patch(importJobs, jobId, {
    status: "queued",
    phase: "Waiting to parse",
    completionClaim: undefined,
    stagedItems: { pages: 0, parts: 0, cursor: 0, part: 1, offset: 0 },
    workflowId,
    updatedAt: ctx.now,
  });
  dropImportSession(ctx, jobId);
  return null;
};

/** `setPhase`: the Workflow's progress, unless the job was canceled. */
export const setPhase = (
  ctx: WriteContext,
  {
    jobId,
    phase,
    status,
  }: { jobId: string; phase: string; status: "importing" | "parsing" }
): { canceled: boolean } => {
  const job = readImportJob(ctx, jobId);
  if (!job) {
    throw new Error("Import job not found");
  }
  assertAccountNotDeleting(ctx);
  if (job.cancelRequested) {
    return { canceled: true };
  }
  ctx.docs.patch(importJobs, jobId, {
    status,
    phase,
    startedAt: job.startedAt ?? ctx.now,
    updatedAt: ctx.now,
  });
  return { canceled: false };
};

/** `bind` (`import/sourceVersion.ts`): the source's version, bound once. */
export const bindSourceVersion = (
  ctx: WriteContext,
  { jobId, sourceEtag }: { jobId: string; sourceEtag: string }
): string => {
  const job = readImportJob(ctx, jobId);
  if (!job) {
    throw new Error("missing_job");
  }
  if (!sourceEtag || sourceEtag.length > 255) {
    throw new Error("invalid_source_etag");
  }
  if (job.sourceEtag && job.sourceEtag !== sourceEtag) {
    throw new Error("source_changed");
  }
  if (!job.sourceEtag) {
    ctx.docs.patch(importJobs, jobId, { sourceEtag });
  }
  return sourceEtag;
};

/** `getWorkflowJob`: what the Workflow reads of its job. */
export const getWorkflowJob = (ctx: WriteContext, jobId: string) => {
  const job = readImportJob(ctx, jobId);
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
};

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

/**
 * `getFailureReportRows`: the job's failed items in source order, a page at
 * a time (`by_job_status_source`), with the backend's cursors.
 */
export const getFailureReportRows = (
  ctx: WriteContext,
  {
    cursor,
    jobId,
    limit,
  }: { cursor: string | null; jobId: string; limit: number }
) => {
  const after = decodePageCursor(cursor, isItemPosition);
  if (after === "end") {
    return lastPage<ImportItemDoc>([]);
  }
  const numItems = Math.max(1, Math.floor(limit));
  const rows = ctx.docs.decode<ImportItemDoc>(
    importJobItems,
    ctx.docs
      .select(importJobItems)
      .where(
        and(
          eq(importJobItems.jobId, jobId),
          eq(importJobItems.status, "failed"),
          after
            ? or(
                gt(importJobItems.sourceIndex, after.sourceIndex),
                and(
                  eq(importJobItems.sourceIndex, after.sourceIndex),
                  or(
                    gt(importJobItems.creationTime, after.creationTime),
                    and(
                      eq(importJobItems.creationTime, after.creationTime),
                      gt(importJobItems.id, after.id)
                    )
                  )
                )
              )
            : undefined
        )
      )
      .orderBy(
        asc(importJobItems.sourceIndex),
        asc(importJobItems.creationTime),
        asc(importJobItems.id)
      )
      .limit(numItems + 1)
      .values()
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
};

/** `findExpiredUploads`: uploads past their time no call is finishing. */
export const findExpiredUploads = (
  ctx: WriteContext,
  limit: number
): { _id: string; sourceKey: string; uploadId: string }[] =>
  ctx.docs
    .decode<SessionDoc>(
      fileUploadSessions,
      ctx.docs
        .select(fileUploadSessions)
        .where(
          and(
            isNotNull(fileUploadSessions.importJobId),
            lt(fileUploadSessions.expiresAt, ctx.now)
          )
        )
        .orderBy(
          asc(fileUploadSessions.expiresAt),
          asc(fileUploadSessions.creationTime)
        )
        .limit(limit)
        .values()
    )
    .flatMap((session) => {
      const job = readImportJob(ctx, session.importJobId as string);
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
    });

/**
 * `expireAbandonedUpload`: fails an import whose upload expired, once its
 * multipart upload is aborted, and queues the source for deletion. A job
 * that is no longer an expired upload is left alone.
 */
export const expireAbandonedUpload = (
  ctx: WriteContext,
  jobId: string
): boolean => {
  const job = readImportJob(ctx, jobId);
  const expiresAt = importSession(ctx, jobId)?.expiresAt;
  if (
    job?.status !== "uploading" ||
    !expiresAt ||
    expiresAt >= ctx.now ||
    (job.completionClaim?.expiresAt ?? 0) > ctx.now
  ) {
    return false;
  }
  assertAccountNotDeleting(ctx);
  queueObjectDeletion(ctx, job.sourceKey);
  ctx.docs.patch(importJobs, jobId, {
    status: "failed",
    phase: "Import failed",
    failureClass: "upload_expired",
    completionClaim: undefined,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  dropImportSession(ctx, jobId);
  return true;
};

/**
 * The first half of `cleanupImportJob`, once its upload is aborted: the
 * source, the report, the staged parts and the files no card took
 * (`getUnclaimedFileKeysPage`) are queued for deletion.
 */
export const queueImportJobObjects = (ctx: WriteContext, job: ImportJobDoc) => {
  queueObjectDeletion(ctx, [
    job.sourceKey,
    job.reportKey,
    ...importStagedPartKeys(
      importUserKeyPrefix(ctx.env, ctx.teakUserId),
      job._id,
      job.stagedItems
    ),
  ]);
  const unclaimed = ctx.docs
    .decode<ImportItemDoc>(
      importJobItems,
      ctx.docs
        .select(importJobItems)
        .where(eq(importJobItems.jobId, job._id))
        .values()
    )
    .flatMap((item) =>
      item.status !== "created" && item.extractedFileKey
        ? [item.extractedFileKey]
        : []
    );
  queueObjectDeletion(ctx, unclaimed);
};

/** `deleteItemsPage`: up to `limit` of a job's items; how many went. */
export const deleteItemsPage = (
  ctx: WriteContext,
  jobId: string,
  limit: number
): number => {
  if (readImportJob(ctx, jobId)) {
    assertAccountNotDeleting(ctx);
  }
  const items = ctx.vault
    .select({ id: importJobItems.id })
    .from(importJobItems)
    .where(eq(importJobItems.jobId, jobId))
    .orderBy(asc(importJobItems.sourceIndex), asc(importJobItems.creationTime))
    .limit(limit)
    .all();
  for (const item of items) {
    assertAccountNotDeleting(ctx);
    ctx.docs.delete(importJobItems, item.id);
  }
  return items.length;
};

/** `deleteJob`. */
export const deleteImportJob = (ctx: WriteContext, jobId: string): null => {
  if (readImportJob(ctx, jobId)) {
    assertAccountNotDeleting(ctx);
    ctx.docs.delete(importJobs, jobId);
  }
  return null;
};
