import { NonRetryableError } from "cloudflare:workflows";
import { Data, Effect } from "effect";
import { type Backend, BackendError } from "./backend";
import { callFilesOp, type OpCaller } from "./filesOps";
import { backendFor, type WorkflowRun } from "./runtime";
import { StepNonRetryable } from "./step";

export type { OpCaller } from "./filesOps";

/** A workflow's backend and op callers; tests pass their own. */
export interface OpDeps {
  backend?: Backend;
  ops?: OpCaller;
}

export const resolveOpDeps = (
  run: WorkflowRun<unknown>,
  deps: OpDeps = {}
): { backend: Backend; ops: OpCaller } => ({
  backend: deps.backend ?? backendFor(run.env, run.params),
  ops: deps.ops ?? ((spec) => callFilesOp(run.env, spec)),
});

export const STEP_BUDGET_MS = 60_000;

export const withinBudget = (startedAt: number, budgetMs = STEP_BUDGET_MS) =>
  Date.now() - startedAt < budgetMs;

/**
 * `callback`'s backend call, where a refusal the backend answered
 * (`BackendError`) can never succeed: it ends the step without retries.
 */
export const backendCall = <T>(
  callback: () => Promise<T>
): Effect.Effect<T, StepNonRetryable | BackendCallFailed> =>
  Effect.tryPromise({
    try: callback,
    catch: (cause) =>
      cause instanceof BackendError
        ? new StepNonRetryable({ message: cause.message })
        : new BackendCallFailed({ cause }),
  });

/** A backend call failed in a way another try may fix. */
export class BackendCallFailed extends Data.TaggedError("BackendCallFailed")<{
  cause: unknown;
}> {}

/** {@link backendCall} for a step body that isn't an Effect yet. */
export const settleBackendErrors = <T>(callback: () => Promise<T>) =>
  Effect.runPromise(
    backendCall(callback).pipe(
      Effect.mapError((error) =>
        error instanceof StepNonRetryable
          ? new NonRetryableError(error.message)
          : error.cause
      )
    )
  );
