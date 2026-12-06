import { NonRetryableError } from "cloudflare:workflows";
import { type WorkflowRpc, WorkflowRpcError } from "../workflowRpc";
import { callFilesOp, type OpCaller } from "./filesOps";
import { gatewayFor, type WorkflowRun } from "./runtime";

export type { OpCaller } from "./filesOps";

/** A workflow's gateway and op callers; tests pass their own. */
export interface OpDeps {
  gateway?: WorkflowRpc;
  ops?: OpCaller;
}

export const resolveOpDeps = (
  run: WorkflowRun<unknown>,
  deps: OpDeps = {}
): { gateway: WorkflowRpc; ops: OpCaller } => ({
  gateway: deps.gateway ?? gatewayFor(run.env, run.params),
  ops: deps.ops ?? ((spec) => callFilesOp(run.env, spec)),
});

export const STEP_BUDGET_MS = 60_000;

export const withinBudget = (startedAt: number, budgetMs = STEP_BUDGET_MS) =>
  Date.now() - startedAt < budgetMs;

export const settleGatewayErrors = async <T>(
  callback: () => Promise<T>
): Promise<T> => {
  try {
    return await callback();
  } catch (error) {
    if (error instanceof WorkflowRpcError) {
      throw new NonRetryableError(error.message);
    }
    throw error;
  }
};
