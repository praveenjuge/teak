import { NonRetryableError } from "cloudflare:workflows";
import {
  isVaultName,
  isWorkflowRpcErrorCode,
  WORKFLOW_RPC_MAX_BATCH_OPS,
  type WorkflowOriginParams,
  type WorkflowRpcGuard,
  type WorkflowRpcKind,
  type WorkflowRpcResponse,
} from "@teak/files-protocol";
import type {
  FunctionArgs,
  FunctionRef,
  FunctionResult,
} from "@teak/shared/appApi";
import { fromWireJson, toWireJson, type Value } from "@teak/shared/wireValue";
import { errorMessage } from "./errors";

const RPC_TIMEOUT_MS = 60_000;
/**
 * A long action (the vector ledger sweep) must not be abandoned and retried
 * while it is still going.
 */
const ACTION_RPC_TIMEOUT_MS = 10 * 60_000 + 30_000;

const WORKFLOW_RPC_UNAVAILABLE = "workflow_rpc_unavailable";

/** The backend didn't answer: worth another try. */
export const isWorkflowRpcUnavailable = (error: unknown): boolean =>
  error instanceof Error && error.message.startsWith(WORKFLOW_RPC_UNAVAILABLE);

export class WorkflowRpcError extends Error {
  readonly code: string | undefined;
  readonly data: unknown;
  /** In a batch, the op that failed: `<function>#<index>`. */
  readonly operation: string | undefined;
  constructor(
    message: string,
    code?: string,
    data?: unknown,
    operation?: string
  ) {
    super(message);
    this.name = "WorkflowRpcError";
    this.code = code;
    this.data = data;
    this.operation = operation;
  }
}

/**
 * One op of `WorkflowRpc.batch`, carrying its function's return type. Make
 * them with `batchOp.query` and `batchOp.mutation`.
 */
export interface BatchOp<Result = unknown> {
  readonly args: unknown;
  readonly kind: "mutation" | "query";
  readonly name: string;
  /** Type only: what the op's function returns. */
  readonly result?: Result;
}

export const batchOp = {
  query: <Ref extends FunctionRef<"query">>(
    ref: Ref,
    args: FunctionArgs<Ref>
  ): BatchOp<FunctionResult<Ref>> => ({
    args,
    kind: "query",
    name: ref,
  }),
  mutation: <Ref extends FunctionRef<"mutation">>(
    ref: Ref,
    args: FunctionArgs<Ref>
  ): BatchOp<FunctionResult<Ref>> => ({
    args,
    kind: "mutation",
    name: ref,
  }),
};

export type BatchResults<Ops extends readonly BatchOp[]> = {
  -readonly [Index in keyof Ops]: Ops[Index] extends BatchOp<infer Result>
    ? Result
    : never;
};

export interface WorkflowRpc {
  action: <Ref extends FunctionRef<"action">>(
    ref: Ref,
    args: FunctionArgs<Ref>
  ) => Promise<FunctionResult<Ref>>;
  /**
   * Runs the ops in order in one call and one vault transaction, checking
   * the guard once before the first; a failed op refuses the whole batch.
   */
  batch: <const Ops extends readonly BatchOp[]>(
    ops: Ops,
    options?: { guard?: WorkflowRpcGuard }
  ) => Promise<BatchResults<Ops>>;
  mutation: <Ref extends FunctionRef<"mutation">>(
    ref: Ref,
    args: FunctionArgs<Ref>,
    options?: { guard?: WorkflowRpcGuard }
  ) => Promise<FunctionResult<Ref>>;
  query: <Ref extends FunctionRef<"query">>(
    ref: Ref,
    args: FunctionArgs<Ref>
  ) => Promise<FunctionResult<Ref>>;
}

/**
 * An account's vault (src/backend/vault/userVault.ts): its gateway runs each
 * call (src/backend/background/gateway.ts).
 */
export interface VaultGateway {
  serveGateway: (
    vault: string,
    payload: unknown
  ) => Promise<WorkflowRpcResponse>;
}

export interface VaultGatewayEnv {
  USER_VAULT?: { getByName: (name: string) => VaultGateway };
}

/** A call to one account's vault gateway. */
const send = async (
  env: VaultGatewayEnv,
  vault: string,
  label: string,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<WorkflowRpcResponse> => {
  const vaults = env.USER_VAULT;
  if (!vaults) {
    throw new NonRetryableError("vault_gateway_not_configured");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      vaults.getByName(vault).serveGateway(vault, payload),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
  } catch (error) {
    throw new Error(
      `${WORKFLOW_RPC_UNAVAILABLE}:${label}:${errorMessage(error)}`
    );
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The gateway for a run's vault. A run without one (started for a backend
 * that is gone) can never reach its data, so each call ends it.
 */
export const createWorkflowRpc = (
  env: VaultGatewayEnv,
  origin: Partial<WorkflowOriginParams>
): WorkflowRpc => {
  const { vault } = origin;
  const post = async (
    label: string,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<unknown> => {
    if (!isVaultName(vault)) {
      throw new NonRetryableError("workflow_rpc_no_vault");
    }
    const envelope = await send(env, vault, label, payload, timeoutMs);
    if (envelope.ok) {
      return envelope.value;
    }
    const { code, data, index, message } = envelope.error;
    const failed = index === undefined ? label : `${label}#${String(index)}`;
    // The guarded write refused: the card is gone or newer work replaced
    // the run, so another try can't land.
    if (isWorkflowRpcErrorCode(code)) {
      throw new NonRetryableError(`${code}:${failed}`);
    }
    if (index === undefined) {
      throw new WorkflowRpcError(message, code, data);
    }
    // Named in the message too: a Workflow step rethrows only the message,
    // and that is what the run's report carries.
    const op = `${(payload.ops as Array<{ name: string }>)[index]?.name ?? label}#${String(index)}`;
    throw new WorkflowRpcError(`${message} [batch op ${op}]`, code, data, op);
  };

  const call = async (
    kind: WorkflowRpcKind,
    name: string,
    args: unknown,
    guard?: WorkflowRpcGuard
  ): Promise<unknown> => {
    const answer = await post(
      name,
      {
        args: toWireJson((args ?? {}) as Value),
        kind,
        name,
        ...(guard ? { guard } : {}),
      },
      kind === "action" ? ACTION_RPC_TIMEOUT_MS : RPC_TIMEOUT_MS
    );
    return fromWireJson(answer as never);
  };

  const batch = async (
    ops: readonly BatchOp[],
    guard?: WorkflowRpcGuard
  ): Promise<unknown[]> => {
    // The gateway refuses a longer batch.
    if (ops.length === 0 || ops.length > WORKFLOW_RPC_MAX_BATCH_OPS) {
      throw new NonRetryableError(
        `workflow_rpc_batch_size:${String(ops.length)}`
      );
    }
    const label = `batch(${ops.map((op) => op.name).join(",")})`;
    const answer = await post(
      label,
      {
        kind: "batch",
        ops: ops.map((op) => ({
          args: toWireJson((op.args ?? {}) as Value),
          kind: op.kind,
          name: op.name,
        })),
        ...(guard ? { guard } : {}),
      },
      RPC_TIMEOUT_MS
    );
    return (answer as unknown[]).map((value) => fromWireJson(value as never));
  };

  return {
    action: (ref, args) => call("action", ref, args) as never,
    mutation: (ref, args, options) =>
      call("mutation", ref, args, options?.guard) as never,
    query: (ref, args) => call("query", ref, args) as never,
    batch: (ops, options) => batch(ops, options?.guard) as never,
  };
};
