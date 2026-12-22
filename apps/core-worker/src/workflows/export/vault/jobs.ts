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

const EXPORT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const EXPORT_CLEANUP_BATCH = 50;
const EXPORT_CLEANUP_PAGES = 20;

export const isActiveExport = (status: string) =>
  ACTIVE_EXPORT_STATUSES.includes(status);

export const readExportJob = (
  ctx: Pick<WriteContext, "docs">,
  jobId: string
): Effect.Effect<ExportJobDoc | null> =>
  ctx.docs.get<ExportJobDoc>(exportJobs, jobId);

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

export const exportArtifactObjectKeys = (artifactKey: string): string[] => [
  artifactKey,
  `${artifactKey}.checkpoint.json`,
  `${artifactKey}.result.json`,
  `${artifactKey}.manifest.json`,
];

const queueExportWorkflow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  userId: string
): Effect.fn.Return<string> {
  const instanceId = exportInstanceId(jobId);
  yield* insertDispatch(ctx, {
    instanceId,
    key: `export:${jobId}`,
    kind: "export",
    params: { jobId, userId },
  });
  return instanceId;
});

export type StartExportResult =
  | { started: true; job: ExportSummary }
  | { started: false; reason: "already_active"; job: ExportSummary }
  | { started: false; reason: "quota_exceeded"; quotaResetMs: number };

export const startExportJob = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<StartExportResult> {
  const jobs = yield* newestJobs(ctx);
  const active = jobs.find((job) => isActiveExport(job.status));
  if (active) {
    return {
      started: false,
      reason: "already_active",
      job: summarizeJob(active, ctx.now),
    };
  }
  const spentAt = yield* lastSuccessfulAt(ctx, jobs);
  if (spentAt !== undefined && ctx.now - spentAt < EXPORT_QUOTA_WINDOW_MS) {
    return {
      started: false,
      reason: "quota_exceeded",
      quotaResetMs: Math.max(0, spentAt + EXPORT_QUOTA_WINDOW_MS - ctx.now),
    };
  }
  const jobId = yield* ctx.docs.insert(exportJobs, {
    status: EXPORT_STATUS.PENDING,
    cancelRequested: false,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  const workflowId = yield* queueExportWorkflow(ctx, jobId, ctx.teakUserId);
  yield* ctx.docs.patch(exportJobs, jobId, { workflowId });
  const job = yield* readExportJob(ctx, jobId);
  if (!job) {
    return yield* Effect.die(new Error("Export job not found"));
  }
  return { started: true, job: summarizeJob(job, ctx.now) };
});

export const cancelExportJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  const job = yield* readExportJob(ctx, jobId);
  if (!job) {
    return yield* Effect.die(new Error("Export job not found"));
  }
  if (!isActiveExport(job.status)) {
    return { canceled: false };
  }
  yield* ctx.docs.patch(exportJobs, jobId, {
    cancelRequested: true,
    status: EXPORT_STATUS.CANCELED,
    failureClass: "canceled",
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
  return { canceled: true };
});

export const failExportJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string,
  failureClass: ExportFailureClass
) {
  if (!(yield* readExportJob(ctx, jobId))) {
    return;
  }
  yield* ctx.docs.patch(exportJobs, jobId, {
    status:
      failureClass === "canceled"
        ? EXPORT_STATUS.CANCELED
        : EXPORT_STATUS.FAILED,
    failureClass,
    completedAt: ctx.now,
    updatedAt: ctx.now,
  });
});

export const completeExportJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    artifactBytes: number;
    artifactKey: string;
    cardCount: number;
    filesIncluded: number;
    filesOmitted: number;
    jobId: string;
  }
) {
  const job = yield* readExportJob(ctx, args.jobId);
  if (!job) {
    return null;
  }
  if (job.status === EXPORT_STATUS.CANCELED || job.cancelRequested === true) {
    yield* queueObjectDeletion(ctx, exportArtifactObjectKeys(args.artifactKey));
    return null;
  }
  yield* ctx.docs.patch(exportJobs, args.jobId, {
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
});

registerDispatchKind("export", {
  delivery: "workflow",
  onFailure: Effect.fnUntraced(function* (ctx, row) {
    const { jobId } = row.params as { jobId: string };
    const job = yield* readExportJob(ctx, jobId);
    if (job && isActiveExport(job.status)) {
      yield* failExportJob(ctx, jobId, "unknown");
    }
  }),
  staleAfterMs: 2 * 60 * 60 * 1000,
  workflow: "export",
});

const findExpiredReadyJobs = Effect.fnUntraced(function* (
  ctx: WriteContext,
  limit: number
) {
  return (yield* ctx.docs.all<ExportJobDoc>(
    exportJobs,
    ctx.docs
      .sql`WHERE status = ${EXPORT_STATUS.READY} AND expires_at <= ${ctx.now} ORDER BY expires_at, creation_time LIMIT ${limit}`
  )).map((job) => ({ _id: job._id, artifactKey: job.artifactKey }));
});

const expireJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  yield* ctx.docs.patch(exportJobs, jobId, {
    status: EXPORT_STATUS.EXPIRED,
    artifactKey: undefined,
    updatedAt: ctx.now,
  });
});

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
          yield* bg.writing(
            Effect.fnUntraced(function* (ctx) {
              yield* expireJob(ctx, job._id);
            })
          );
          expired += 1;
        }
        if (jobs.length < limit) {
          break;
        }
      }
      if (skipped.size > 0) {
        return yield* Effect.die(
          new Error(`export_artifact_delete_failed:${String(skipped.size)}`)
        );
      }
      return expired;
    })
  );
