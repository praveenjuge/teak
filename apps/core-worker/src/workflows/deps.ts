import { NonRetryableError } from "cloudflare:workflows";
import { type Backend, BackendError } from "./backend";
import { callFilesOp, type OpCaller } from "./filesOps";
import { backendFor, type WorkflowRun } from "./runtime";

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

export const settleBackendErrors = async <T>(
  callback: () => Promise<T>
): Promise<T> => {
  try {
    return await callback();
  } catch (error) {
    if (error instanceof BackendError) {
      throw new NonRetryableError(error.message);
    }
    throw error;
  }
};
