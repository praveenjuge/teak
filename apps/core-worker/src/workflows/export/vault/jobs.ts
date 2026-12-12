import type { Doc } from "@teak/api/appApi/model";
import {
  filesExportKeyRoot,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import type { BackgroundContext } from "../../../backend/background/context";
import { coreOp } from "../../../backend/background/core";
import { registerDispatchKind } from "../../../backend/background/dispatch";
import {
  ACTIVE_EXPORT_STATUSES,
  EXPORT_QUOTA_WINDOW_MS,
  type ExportSummary,
  lastSuccessfulAt,
  newestJobs,
  summarizeJob,
} from "../../../backend/jobs/exports";
import type { ReadEnv } from "../../../backend/reads/context";
import { exportJobs } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import {
  insertDispatch,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { exportInstanceId } from "../../../protocol";
import { sha256Hex } from "../../../services/crypto";

// A data export's job, from start to expiry (`dataExport.ts`,
// `export/workflowRun.ts`, `export/artifactKey.ts`): starting one within
// the weekly quota queues the export Workflow in the outbox, a cancel or a
// dead run ends it, and a ready artifact expires a week after it was made
// (`cleanupExpiredExports`, the hourly sweep).

export type ExportJobDoc = Doc<"exportJobs">;

export const EXPORT_STATUS = {
  PENDING: "pending",
  RUNNING: "running",
  READY: "ready",
  FAILED: "failed",
  CANCELED: "canceled",
  EXPIRED: "expired",
} as const;

export const EXPORT_FAILURE_CLASSES = [
  "cap_exceeded",
  "archive_failed",
  "storage_failed",
  "canceled",
  "unknown",
] as const;

export type ExportFailureClass = (typeof EXPORT_FAILURE_CLASSES)[number];

/** `EXPORT_RETENTION_MS`: a ready artifact lasts a week. */
const EXPORT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Expired jobs one sweep write handles (`EXPORT_CLEANUP_BATCH`). */
const EXPORT_CLEANUP_BATCH = 50;
/** Pages one sweep reads before it stops (`MAX_PAGES`). */
const EXPORT_CLEANUP_PAGES = 20;

export const isActiveExport = (status: string) =>
  ACTIVE_EXPORT_STATUSES.includes(status);

/** The job with this ID, or null. */
export const readExportJob = (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): ExportJobDoc | null => ctx.docs.get<ExportJobDoc>(exportJobs, jobId);

/** `buildArtifactKey`: where the job's ZIP goes. */
export const buildArtifactKey = (
  env: Pick<ReadEnv, "R2_KEY_PREFIX">,
  userId: string,
  jobId: string,
  nowMs: number
): Promise<string> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hashUserId = (yield* sha256Hex(userId)).slice(0, 16);
      const stamp = new Date(nowMs).toISOString().slice(0, 10);
      const root = filesExportKeyRoot(parseFilesKeyPrefix(env.R2_KEY_PREFIX));
      return `${root}${hashUserId}/${jobId}-${stamp}.zip`;
    })
  );

/** `exportArtifactObjectKeys`: the ZIP and the sidecars a run writes. */
export const exportArtifactObjectKeys = (artifactKey: string): string[] => [
  artifactKey,
  `${artifactKey}.checkpoint.json`,
  `${artifactKey}.result.json`,
  `${artifactKey}.manifest.json`,
];

/** `queueExportWorkflow`: the run, recorded in the outbox. */
const queueExportWorkflow = (
  ctx: WriteContext,
  jobId: string,
  userId: string
): string => {
  const instanceId = exportInstanceId(jobId);
  insertDispatch(ctx, {
    instanceId,
    key: `export:${jobId}`,
    kind: "export",
    params: { jobId, userId },
  });
  return instanceId;
};

export type StartExportResult =
  | { started: true; job: ExportSummary }
  | { started: false; reason: "already_active"; job: ExportSummary }
  | { started: false; reason: "quota_exceeded"; quotaResetMs: number };

/** `startExportJob`: a new export, unless one runs or the quota is spent. */
export const startExportJob = (ctx: WriteContext): StartExportResult => {
  const jobs = newestJobs(ctx);
  const active = jobs.find((job) => isActiveExport(job.status));
  if (active) {
    return {
      started: false,
      reason: "already_active",
      job: summarizeJob(active, ctx.now),
    };
  }
  const spentAt = lastSuccessfulAt(ctx, jobs);
  if (spentAt !== undefined && ctx.now - spentAt < EXPORT_QUOTA_WINDOW_MS) {
    return {
      started: false,
      reason: "quota_exceeded",
      quotaResetMs: Math.max(0, spentAt + EXPORT_QUOTA_WINDOW_MS - ctx.now),
    };
  }
  const jobId = ctx.docs.insert(exportJobs, {
    status: EXPORT_STATUS.PENDING,
    cancelRequested: false,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  const workflowId = queueExportWorkflow(ctx, jobId, ctx.teakUserId);
  ctx.docs.patch(exportJobs, jobId, { workflowId });
  const job = readExportJob(ctx, jobId);
  if (!job) {
    throw new Error("Export job not found");
  }
  return { started: true, job: summarizeJob(job, ctx.now) };
};

/** `cancelExport`: a pending or running export ends as canceled. */
export const cancelExportJob = (ctx: WriteContext, jobId: string) => {
  const job = readExportJob(ctx, jobId);
  if (!job) {
    throw new Error("Export job not found");
  }
  if (!isActiveExport(job.status)) {
    return { canceled: false };
  }
  ctx.docs.patch(exportJobs, jobId, {
    cancelRequested: true,
    status: EXPORT_STATUS.CANCELED,
    failureClass: "canceled",
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  return { canceled: true };
};

/** `failExportJob`: the export ends as canceled or failed. */
export const failExportJob = (
  ctx: WriteContext,
  jobId: string,
  failureClass: ExportFailureClass
) => {
  if (!readExportJob(ctx, jobId)) {
    return;
  }
  ctx.docs.patch(exportJobs, jobId, {
    status:
      failureClass === "canceled"
        ? EXPORT_STATUS.CANCELED
        : EXPORT_STATUS.FAILED,
    failureClass,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
};

/** `completeExport`: ready for a week, or its files go if it was canceled. */
export const completeExportJob = (
  ctx: WriteContext,
  args: {
    artifactBytes: number;
    artifactKey: string;
    cardCount: number;
    filesIncluded: number;
    filesOmitted: number;
    jobId: string;
  }
) => {
  const job = readExportJob(ctx, args.jobId);
  if (!job) {
    return null;
  }
  if (job.status === EXPORT_STATUS.CANCELED || job.cancelRequested === true) {
    queueObjectDeletion(ctx, exportArtifactObjectKeys(args.artifactKey));
    return null;
  }
  ctx.docs.patch(exportJobs, args.jobId, {
    status: EXPORT_STATUS.READY,
    artifactKey: args.artifactKey,
    artifactBytes: args.artifactBytes,
    cardCount: args.cardCount,
    filesIncluded: args.filesIncluded,
    filesOmitted: args.filesOmitted,
    completedAt: ctx.now,
    quotaCountedAt: ctx.now,
    expiresAt: ctx.now + EXPORT_RETENTION_MS,
    updatedAt: ctx.now,
  });
  return null;
};

// `exportDispatch`: an export whose Workflow died fails, unless it finished.
registerDispatchKind("export", {
  delivery: "workflow",
  onFailure: (ctx, row) => {
    const { jobId } = row.params as { jobId: string };
    const job = readExportJob(ctx, jobId);
    if (job && isActiveExport(job.status)) {
      failExportJob(ctx, jobId, "unknown");
    }
  },
  staleAfterMs: 2 * 60 * 60 * 1000,
  workflow: "export",
});

/** `findExpiredReadyJobs`: ready exports past their expiry. */
const findExpiredReadyJobs = (ctx: WriteContext, limit: number) =>
  ctx.docs
    .all<ExportJobDoc>(
      exportJobs,
      ctx.docs
        .sql`WHERE status = ${EXPORT_STATUS.READY} AND expires_at <= ${ctx.now} ORDER BY expires_at, creation_time LIMIT ${limit}`
    )
    .map((job) => ({ _id: job._id, artifactKey: job.artifactKey }));

/** `expireJob`: the export can no longer be downloaded. */
const expireJob = (ctx: WriteContext, jobId: string) => {
  ctx.docs.patch(exportJobs, jobId, {
    status: EXPORT_STATUS.EXPIRED,
    artifactKey: undefined,
    updatedAt: ctx.now,
  });
};

/**
 * `expireExportArtifacts` (the Core Worker's maintenance run): each expired
 * export's files are deleted, then the job expires. A job whose files
 * couldn't be deleted is kept for the next sweep, and the sweep throws so
 * it is counted as failed. Answers how many expired.
 */
export const cleanupExpiredExports = (bg: BackgroundContext): Promise<number> =>
  runRejectingAsThrown(
    Effect.gen(function* () {
      const skipped = new Set<string>();
      let expired = 0;
      for (let page = 0; page < EXPORT_CLEANUP_PAGES; page += 1) {
        const limit = EXPORT_CLEANUP_BATCH + skipped.size;
        const jobs = yield* bg.writing((ctx) =>
          findExpiredReadyJobs(ctx, limit)
        );
        for (const job of jobs.filter((row) => !skipped.has(row._id))) {
          if (job.artifactKey) {
            const keys = exportArtifactObjectKeys(job.artifactKey);
            const deleted = yield* coreOp(bg.env, (core) =>
              core.deleteObjects({ keys })
            ).pipe(
              Effect.catch(({ cause: error }) =>
                Effect.sync(() => {
                  console.error("[exports] artifact delete failed", {
                    error:
                      error instanceof Error ? error.message : String(error),
                    jobId: job._id,
                  });
                  return null;
                })
              )
            );
            if (deleted?.kind !== "ok") {
              skipped.add(job._id);
              continue;
            }
          }
          yield* bg.writing((ctx) => {
            expireJob(ctx, job._id);
          });
          expired += 1;
        }
        if (jobs.length < limit) {
          break;
        }
      }
      if (skipped.size > 0) {
        throw new Error(
          `export_artifact_delete_failed:${String(skipped.size)}`
        );
      }
      return expired;
    })
  );
