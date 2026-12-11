import type { WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { Data, Effect } from "effect";
import { errorMessage } from "../errors";
import type { FilesOpsEnv } from "../ops";
import type {
  WorkflowCompletionStatus,
  WorkflowOriginParams,
} from "../protocol";
import type { TelemetryEnvVars } from "../telemetry";
import { type Backend, createBackend, type VaultCallsEnv } from "./backend";
import { runInWorkflow } from "./step";

export interface BackgroundEnv
  extends FilesOpsEnv,
    VaultCallsEnv,
    TelemetryEnvVars {
  AI_BACKFILL?: Queue<unknown>;
  R2_EVENTS?: Queue<unknown>;
}

export interface StepContext {
  attempt: number;
}

export type StepConfig = WorkflowStepConfig;

export interface Steps {
  do: {
    <T>(name: string, callback: (ctx: StepContext) => Promise<T>): Promise<T>;
    <T>(
      name: string,
      config: StepConfig,
      callback: (ctx: StepContext) => Promise<T>
    ): Promise<T>;
  };
  sleep: (name: string, duration: number | string) => Promise<void>;
}

export interface WorkflowRun<Params> {
  env: BackgroundEnv;
  instanceId: string;
  params: Params & WorkflowOriginParams;
  step: Steps;
}

/** Only the origin field of a run's params: its vault. */
export const workflowOrigin = (
  params: WorkflowOriginParams
): WorkflowOriginParams => ({ vault: params.vault });

export const backendFor = (
  env: BackgroundEnv,
  params: WorkflowOriginParams
): Backend => createBackend(env, workflowOrigin(params));

export const BACKEND_STEP: StepConfig = {
  retries: { backoff: "exponential", delay: "5 seconds", limit: 8 },
  timeout: "2 minutes",
};

/**
 * A step Workflows tries `attempts` times in all, waiting `delayMs` before
 * the second try and doubling the wait after each one.
 */
export const exponentialStep = (
  attempts: number,
  delayMs: number,
  timeout: StepConfig["timeout"] = "10 minutes"
): StepConfig => ({
  retries: {
    backoff: "exponential",
    delay: delayMs,
    limit: Math.max(0, attempts - 1),
  },
  timeout,
});

/**
 * A step whose `delay` works out each wait itself. Constant backoff, or
 * Workflows' exponential backoff would scale the computed wait again.
 */
export const computedBackoff = (
  delay: NonNullable<StepConfig["retries"]>["delay"],
  limit: number,
  timeout: StepConfig["timeout"]
): StepConfig => ({
  retries: { backoff: "constant", delay, limit },
  timeout,
});

export const stepAttempts = (config: StepConfig): number =>
  (config.retries?.limit ?? 0) + 1;

/**
 * One durable step per page, named `${name} 1`, `${name} 2`, and so on from
 * `firstPage`: the names are workflow history, so they never change. Yields
 * each page's result; the caller stops with `break` or `return`. Runs at
 * most `maxPages` pages.
 */
export async function* stepPages<T>(
  step: Steps,
  name: string,
  config: StepConfig,
  body: (page: number, ctx: StepContext) => Promise<T>,
  { firstPage = 1, maxPages = Number.POSITIVE_INFINITY } = {}
): AsyncGenerator<T, void, undefined> {
  for (let page = firstPage; page < firstPage + maxPages; page += 1) {
    yield await step.do(`${name} ${page}`, config, (ctx) => body(page, ctx));
  }
}

export const NO_RETRY = (
  timeout: StepConfig["timeout"] = "10 minutes"
): StepConfig => ({ retries: { delay: 0, limit: 0 }, timeout });

/** The run's body failed; the run ends errored with what it threw. */
class RunFailed extends Data.TaggedError("RunFailed")<{ cause: unknown }> {}

/** Reporting the run's end failed after every try; the run still ends. */
class CompletionReportFailed extends Data.TaggedError(
  "CompletionReportFailed"
)<{ cause: unknown }> {}

/**
 * Runs the workflow's `body` and reports its end through the gateway, in
 * the durable step `report complete` or `report errored` (names that are
 * workflow history). A run whose body fails is reported errored and fails
 * as the body threw; a report that can't be made is logged, not thrown.
 */
export const runReported = <T>(
  run: WorkflowRun<unknown>,
  body: () => Promise<T>,
  backend: Backend = backendFor(run.env, run.params)
): Promise<T> => {
  const report = (status: WorkflowCompletionStatus, error?: string) =>
    Effect.tryPromise({
      try: () =>
        run.step.do(
          `report ${status}`,
          {
            retries: { backoff: "exponential", delay: "10 seconds", limit: 6 },
          },
          async () => {
            await backend.completeDispatch({
              instanceId: run.instanceId,
              status,
              ...(error ? { error: error.slice(0, 300) } : {}),
            });
            return null;
          }
        ),
      catch: (cause) => new CompletionReportFailed({ cause }),
    }).pipe(
      Effect.catchTag("CompletionReportFailed", ({ cause }) =>
        Effect.logError("[workflows] completion report failed").pipe(
          Effect.annotateLogs({ error: errorMessage(cause) })
        )
      )
    );
  return runInWorkflow(
    run.env,
    Effect.tryPromise({
      try: body,
      catch: (cause) => new RunFailed({ cause }),
    }).pipe(
      Effect.tapError(({ cause }) => report("errored", errorMessage(cause))),
      Effect.tap(() => report("complete")),
      Effect.annotateLogs({ instanceId: run.instanceId }),
      Effect.withSpan("workflow run")
    )
  );
};

export const stopRun = (reason: string): never => {
  throw new NonRetryableError(reason);
};
