import type { WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { Effect } from "effect";
import { failureOf } from "../boundary/entry";
import { errorMessage } from "../errors";
import type { FilesOpsEnv } from "../ops";
import type {
  WorkflowCompletionStatus,
  WorkflowOriginParams,
} from "../protocol";
import type { TelemetryEnvVars } from "../telemetry";
import { type Backend, createBackend, type VaultCallsEnv } from "./backend";
import { call, causeOf, effectSteps, type WorkflowServices } from "./step";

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

export const NO_RETRY = (
  timeout: StepConfig["timeout"] = "10 minutes"
): StepConfig => ({ retries: { delay: 0, limit: 0 }, timeout });

/**
 * The workflow's `body`, reporting its end through the gateway in the
 * durable step `report complete` or `report errored` (names that are
 * workflow history). A run whose body fails is reported errored and fails
 * as the body failed; a report that can't be made is logged, not failed.
 */
export const runReported = <T, E>(
  run: WorkflowRun<unknown>,
  body: Effect.Effect<T, E, WorkflowServices>,
  backend: Backend = backendFor(run.env, run.params)
): Effect.Effect<T, E, WorkflowServices> => {
  const steps = effectSteps(run.step);
  const report = (status: WorkflowCompletionStatus, error?: string) =>
    steps
      .run(
        `report ${status}`,
        {
          retries: { backoff: "exponential", delay: "10 seconds", limit: 6 },
        },
        () =>
          call(() =>
            backend.completeDispatch({
              instanceId: run.instanceId,
              status,
              ...(error ? { error: error.slice(0, 300) } : {}),
            })
          ).pipe(Effect.as(null))
      )
      .pipe(
        Effect.catch((failure) =>
          Effect.logError("[workflows] completion report failed").pipe(
            Effect.annotateLogs({ error: errorMessage(causeOf(failure)) })
          )
        )
      );
  return body.pipe(
    Effect.tapCause((cause) =>
      report("errored", errorMessage(failureOf(cause)))
    ),
    Effect.tap(() => report("complete")),
    Effect.annotateLogs({ instanceId: run.instanceId }),
    Effect.withSpan("workflow run")
  );
};

export const stopRun = (reason: string): never => {
  throw new NonRetryableError(reason);
};
