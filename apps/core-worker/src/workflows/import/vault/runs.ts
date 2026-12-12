import { Cause, Effect, Exit } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import type { BackgroundContext } from "../../../backend/background/context";
import { assertKeyInNamespace, coreOp } from "../../../backend/background/core";
import {
  type DispatchRow,
  registerDispatchKind,
} from "../../../backend/background/dispatch";
import { fileUploadSessions } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { queueObjectDeletion } from "../../../backend/writes/outbox";
import {
  importStagedPartKeys,
  importUserKeyPrefix,
  isActiveImport,
} from "./constants";
import {
  CLEANUP_IMPORT_KIND,
  deleteImportJob,
  deleteItemsPage,
  expireAbandonedUpload,
  findExpiredUploads,
  finishImportJob,
  importSession,
  queueImportJobObjects,
  readImportJob,
} from "./jobs";

// How an import's background work is sent and settled
// (`import/workflowRun.ts`, `import/runImport.ts`): the import Workflow,
// the cleanup of a finished job when the next one starts, and the hourly
// expiry of uploads nobody finished (`expireImportUploads`).

/**
 * `failImportRun`: an import whose Workflow died fails, and the parts it
 * staged are deleted. While the account is being deleted the job is left to
 * account deletion, which cancels it.
 */
const failImportRun = (ctx: WriteContext, row: DispatchRow) => {
  const { jobId } = row.params as { jobId: string };
  const job = readImportJob(ctx, jobId);
  if (!(job && isActiveImport(job.status))) {
    return;
  }
  if (!ctx.account.deleting) {
    finishImportJob(ctx, {
      failureClass: "import_workflow_failed",
      jobId,
      status: "failed",
    });
  }
  queueObjectDeletion(
    ctx,
    importStagedPartKeys(
      importUserKeyPrefix(ctx.env, ctx.teakUserId),
      jobId,
      job.stagedItems
    )
  );
};

registerDispatchKind("import", {
  delivery: "workflow",
  onFailure: failImportRun,
  staleAfterMs: 6 * 60 * 60 * 1000,
  workflow: "import",
});

/** `abortImportUpload`: the job's multipart upload, aborted for sure. */
const abortImportUpload = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  key: string,
  uploadId: string | undefined
) {
  if (!uploadId) {
    return;
  }
  yield* Effect.try(() => assertKeyInNamespace(bg.env, key));
  const result = yield* coreOp(bg.env, (core) =>
    core.abortMultipart({ key, uploadId })
  );
  if (result.kind !== "ok") {
    return yield* Effect.fail(new Error("import_upload_abort_unavailable"));
  }
});

/** How many of a job's items one cleanup write deletes. */
const CLEANUP_PAGE = 200;

/**
 * `cleanupImportJob`: a finished job's upload is aborted, its objects are
 * queued for deletion, then its items and the job go. It is a call in the
 * outbox, which retries one that throws.
 */
const cleanup = Effect.fn("cleanupImportJob")(function* (
  bg: BackgroundContext,
  jobId: string
) {
  const found = yield* bg.writing((ctx) => {
    const job = readImportJob(ctx, jobId);
    return job ? { job, session: importSession(ctx, jobId) } : null;
  });
  if (!found) {
    return;
  }
  const { job, session } = found;
  yield* abortImportUpload(bg, job.sourceKey, session?.uploadId);
  yield* bg.writing((ctx) => {
    queueImportJobObjects(ctx, job);
    if (session) {
      ctx.docs.delete(fileUploadSessions, session._id);
    }
  });
  while (
    (yield* bg.writing((ctx) => deleteItemsPage(ctx, jobId, CLEANUP_PAGE))) > 0
  ) {
    // Each page is a write of its own.
  }
  yield* bg.writing((ctx) => deleteImportJob(ctx, jobId));
});
export const cleanupImportJob = (bg: BackgroundContext, jobId: string) =>
  runRejectingAsThrown(cleanup(bg, jobId));

registerDispatchKind(CLEANUP_IMPORT_KIND, {
  delivery: "call",
  run: (bg, row) => cleanup(bg, (row.params as { jobId: string }).jobId),
});

/** `EXPIRED_PAGE`: how many expired uploads one read finds. */
const EXPIRED_PAGE = 50;

/**
 * The hourly cron's `expireImportUploads`, for one vault: each upload past
 * its time is aborted, then its job fails and its source is queued for
 * deletion. Answers how many expired; throws when one couldn't be, so the
 * sweep runs again.
 */
export const expireAbandonedImportUploads = (
  bg: BackgroundContext
): Promise<number> =>
  runRejectingAsThrown(
    Effect.gen(function* () {
      const jobs = yield* bg.writing((ctx) =>
        findExpiredUploads(ctx, EXPIRED_PAGE)
      );
      let expired = 0;
      let failed = 0;
      for (const job of jobs) {
        const outcome = yield* Effect.exit(
          abortImportUpload(bg, job.sourceKey, job.uploadId).pipe(
            Effect.andThen(() =>
              bg.writing((ctx) => expireAbandonedUpload(ctx, job._id))
            )
          )
        );
        if (Exit.isSuccess(outcome)) {
          if (outcome.value) {
            expired += 1;
          }
        } else {
          const error = Cause.squash(outcome.cause);
          failed += 1;
          console.error("[imports] upload not expired", {
            error: error instanceof Error ? error.message : String(error),
            jobId: job._id,
          });
        }
      }
      if (failed > 0) {
        throw new Error(
          `Import cleanup incomplete for ${failed} jobs; retry required`
        );
      }
      return expired;
    })
  );
