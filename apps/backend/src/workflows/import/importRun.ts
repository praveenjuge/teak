import { Effect } from "effect";
import type { Id } from "../../backend/documents/model";
import type { ImportParams } from "../../protocol";
import { isBackendUnavailable } from "../backend";
import { type OpDeps, resolveOpDeps } from "../deps";
import { isRetryableFilesError } from "../filesOps";
import {
  exponentialStep,
  type StepContext,
  stepAttempts,
  type WorkflowRun,
} from "../runtime";
import {
  causeOf,
  effectful,
  effectSteps,
  StepFailed,
  type WorkflowServices,
} from "../step";
import { type ImportIndexItem } from "./indexItems";
import type { getWorkflowJob } from "./vault/jobs";

export type WorkflowJob = NonNullable<
  Effect.Success<ReturnType<typeof getWorkflowJob>>
>;
export type StagedState = NonNullable<WorkflowJob["stagedItems"]>;

export type StagedItem = Omit<
  Extract<ImportIndexItem, { status: "pending" }>,
  "status"
>;

export type Outcome<T = object> =
  ({ ok: true } & T) | { failureClass: string; ok: false };

export const IMPORT_STEP = exponentialStep(6, 10_000);

export const failureClassOf = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message.slice(0, 160) : fallback;

/** What every stage of an import's run works with. */
export const openImportRun = (run: WorkflowRun<ImportParams>, deps: OpDeps) => {
  const { backend, ops } = resolveOpDeps(run, deps);
  const { env, step } = run;
  const steps = effectSteps(step);
  const jobId = run.params.jobId as Id<"importJobs">;
  const imports = effectful(backend.imports());
  const bucket = () => env.BUCKET;
  const failWith = (message: string) =>
    Effect.fail(new StepFailed({ message }));

  const loadJob = () => imports.getImportJob({ jobId });

  // A Files op that says a retry can clear it (an R2 hiccup) retries the
  // step; on its last attempt it fails the page or batch, as any other error.
  let lastAttempt = false;
  const importStep =
    <T, E>(body: () => Effect.Effect<T, E, WorkflowServices>) =>
    (ctx: StepContext) =>
      Effect.suspend(() => {
        lastAttempt = ctx.attempt >= stepAttempts(IMPORT_STEP);
        return body();
      });
  const shouldRetry = (failure: unknown) => {
    const error = causeOf(failure);
    return (
      isBackendUnavailable(error) ||
      (isRetryableFilesError(error) && !lastAttempt)
    );
  };

  const ensureOwned = Effect.fn(function* (userId: string, key: string) {
    if (!(yield* imports.registerObject({ key, userId }))) {
      return yield* failWith("account_storage_write_denied");
    }
  });

  const bindSourceVersion = Effect.fn(function* (job: WorkflowJob) {
    if (job.sourceEtag) {
      return job.sourceEtag;
    }
    const head = yield* ops({
      op: "head-object",
      params: { key: job.sourceKey },
    });
    if (head.kind !== "ok" || !head.data.exists || !head.data.etag) {
      return yield* failWith("missing_source");
    }
    if (head.data.size !== job.fileSize) {
      return yield* failWith("source_changed");
    }
    const bound: string = yield* imports.bindImportSource({
      jobId,
      sourceEtag: head.data.etag,
    });
    return bound;
  });

  return {
    backend,
    bindSourceVersion,
    bucket,
    ensureOwned,
    env,
    failWith,
    importStep,
    imports,
    jobId,
    loadJob,
    ops,
    shouldRetry,
    step,
    steps,
  };
};

export type ImportRun = ReturnType<typeof openImportRun>;
