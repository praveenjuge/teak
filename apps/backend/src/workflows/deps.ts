import { Clock, Data, Effect } from "effect";
import type { FilesOp, FilesOpResult } from "../ops/ops";
import type { FilesOpOutcome } from "../protocol";
import { type Backend, BackendError } from "./backend";
import {
  type FilesOpCall,
  type FilesOpRunner,
  filesOp,
  filesOpCause,
} from "./filesOps";
import { backendFor, type WorkflowRun } from "./runtime";
import { StepCallFailed, StepNonRetryable } from "./step";

/** Runs a files op in a step, failing the way any other call in it does. */
export type StepOps = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Effect.Effect<FilesOpOutcome<FilesOpResult<Op>>, StepCallFailed>;

export interface OpDeps {
  backend?: Backend;
  ops?: FilesOpRunner;
}

export const resolveOpDeps = (
  run: WorkflowRun<unknown>,
  deps: OpDeps = {}
): { backend: Backend; ops: StepOps } => {
  const runOp: FilesOpRunner = deps.ops ?? ((spec) => filesOp(run.env, spec));
  return {
    backend: deps.backend ?? backendFor(run.env, run.params),
    ops: (spec) =>
      runOp(spec).pipe(
        Effect.mapError(
          (error) => new StepCallFailed({ cause: filesOpCause(error) })
        )
      ),
  };
};

export const STEP_BUDGET_MS = 60_000;

export const withinBudget = (startedAt: number, budgetMs = STEP_BUDGET_MS) =>
  Effect.map(Clock.currentTimeMillis, (now) => now - startedAt < budgetMs);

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

export class BackendCallFailed extends Data.TaggedError("BackendCallFailed")<{
  cause: unknown;
}> {}
