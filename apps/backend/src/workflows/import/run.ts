import { Effect, Result } from "effect";
import { failureOf } from "../../boundary/entry";
import { errorMessage } from "../../errors";
import type { ImportParams } from "../../protocol";
import { backendCall, type OpDeps } from "../deps";
import {
  BACKEND_STEP,
  exponentialStep,
  runReported,
  type WorkflowRun,
} from "../runtime";
import {
  call,
  causeOf,
  StepNonRetryable,
  type WorkflowServices,
} from "../step";
import { finalizeImport } from "./finalizeImport";
import { type BatchOutcome, importBatches } from "./importBatches";
import { type StagedState, IMPORT_STEP, openImportRun } from "./importRun";
import { indexPages } from "./indexPages";

export type ImportOutcome = "canceled" | "completed" | "failed";

const FINALIZE_STEP = exponentialStep(3, 500);
const TERMINAL_STATUSES = new Set(["completed", "failed", "canceled"]);

export const runImport = (
  run: WorkflowRun<ImportParams>,
  deps: OpDeps = {}
): Effect.Effect<{ status: ImportOutcome }, unknown, WorkflowServices> => {
  const opened = openImportRun(run, deps);
  const { backend, importStep, jobId, loadJob, step, steps } = opened;
  const { indexStagedPage, resumeStagedIndex } = indexPages(opened);
  const { importStagedBatches, unclaimedStagedFiles } = importBatches(opened);
  const finalizeObjects = finalizeImport(
    opened,
    unclaimedStagedFiles,
    deps.ops
  );

  let settled = false;
  const finalize = Effect.fn(function* (
    status: ImportOutcome,
    failureClass?: string
  ) {
    const finalized = yield* Effect.result(
      steps.run("finalize import objects", FINALIZE_STEP, () =>
        finalizeObjects()
      )
    );
    if (Result.isFailure(finalized)) {
      yield* Effect.logError("[workflows/import] finalization failed").pipe(
        Effect.annotateLogs({
          error: errorMessage(causeOf(finalized.failure)),
          jobId,
        })
      );
    }
    const reportKey = Result.isSuccess(finalized)
      ? finalized.success.reportKey
      : undefined;
    const finalFailureClass = Result.isFailure(finalized)
      ? (failureClass ?? "import_finalization_failed")
      : failureClass;
    yield* steps.run("finish job", BACKEND_STEP, () =>
      backendCall(() =>
        backend.imports().finishImportJob({
          jobId,
          status,
          ...(reportKey ? { reportKey } : {}),
          ...(finalFailureClass ? { failureClass: finalFailureClass } : {}),
        })
      ).pipe(Effect.as(null))
    );
    settled = true;
    return { status };
  });

  const setPhase = (status: "importing" | "parsing", phase: string) =>
    steps.run(`set ${status} phase`, BACKEND_STEP, () =>
      backendCall(() =>
        backend.imports().setImportPhase({ jobId, phase, status })
      )
    );

  const indexSource = Effect.fn(function* (staged: StagedState) {
    let page = staged.pages;
    let cursor = staged.cursor ?? 0;
    const seen = new Set<string>();
    if (page > 0) {
      const resumed = yield* steps.run(
        "resume staged index",
        IMPORT_STEP,
        importStep(() => resumeStagedIndex(page))
      );
      if (!resumed.ok) {
        return yield* finalize("failed", resumed.failureClass);
      }
      for (const url of resumed.urls) {
        seen.add(url);
      }
      cursor = resumed.cursor;
      page -= 1;
    }
    for (let pageNumber = page + 1; ; pageNumber += 1) {
      const indexed = yield* steps.run(
        `index page ${pageNumber}`,
        IMPORT_STEP,
        importStep(() => indexStagedPage(pageNumber, cursor, seen))
      );
      if (!indexed.ok) {
        return yield* finalize("failed", indexed.failureClass);
      }
      for (const url of indexed.urls) {
        seen.add(url);
      }
      if (indexed.nextCursor === undefined) {
        return null;
      }
      cursor = indexed.nextCursor;
    }
  });

  const body = Effect.fn("import")(function* () {
    const job = yield* steps.run("load job", BACKEND_STEP, () => loadJob());
    if (!job) {
      return yield* Effect.fail(
        new StepNonRetryable({ message: "import_job_missing" })
      );
    }
    if (TERMINAL_STATUSES.has(job.status)) {
      settled = true;
      return { status: job.status as ImportOutcome };
    }
    // Every job stages its items in R2 now; one from before that can't run.
    const staged = job.stagedItems;
    if (!staged) {
      return yield* finalize("failed", "import_job_unstaged");
    }
    if (job.status !== "importing") {
      if ((yield* setPhase("parsing", "Parsing import file")).canceled) {
        return yield* finalize("canceled");
      }
      const failed = yield* indexSource(staged);
      if (failed) {
        return failed;
      }
      if ((yield* setPhase("importing", "Importing cards")).canceled) {
        return yield* finalize("canceled");
      }
    }
    for (let round = 1; ; round += 1) {
      const outcome: BatchOutcome = yield* steps.run(
        `import cards ${round}`,
        IMPORT_STEP,
        importStep(() => importStagedBatches())
      );
      switch (outcome.kind) {
        case "canceled":
          return yield* finalize("canceled");
        case "done":
          return yield* finalize("completed");
        case "failed":
          return yield* finalize("failed", outcome.failureClass);
        case "sleep":
          yield* call(() =>
            step.sleep(`card rate limit ${round}`, outcome.delayMs)
          );
          break;
        default:
          break;
      }
    }
  });

  return runReported(
    run,
    body().pipe(
      Effect.tapCause(() =>
        settled
          ? Effect.void
          : finalize("failed", "import_workflow_failed").pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "[workflows/import] could not finish the job"
                ).pipe(
                  Effect.annotateLogs({
                    error: errorMessage(failureOf(cause)),
                    jobId,
                  })
                )
              )
            )
      )
    ),
    backend
  );
};
