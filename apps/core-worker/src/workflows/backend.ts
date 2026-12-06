import { NonRetryableError } from "cloudflare:workflows";
import {
  isVaultName,
  isWorkflowRpcErrorCode,
  type WorkflowOriginParams,
  type WorkflowRpcGuard,
} from "@teak/files-protocol";
import type { z } from "zod";
import { MAX_BATCH_OPS, type PortOp } from "../backend/background/ports";
import { WORKFLOW_PORTS } from "../backend/background/registry";
import { errorMessage } from "../errors";

// A run's calls into its account's vault: typed Durable Object RPC
// (`UserVault.workflowCall` and `workflowBatch`) to the functions in
// `WORKFLOW_PORTS` (src/backend/background/registry.ts), whose definitions
// give each call its argument and result types.

const RPC_TIMEOUT_MS = 60_000;
/**
 * A long action (the vector ledger sweep) must not be abandoned and retried
 * while it is still going.
 */
const ACTION_RPC_TIMEOUT_MS = 10 * 60_000 + 30_000;

export { MAX_BATCH_OPS } from "../backend/background/ports";

const BACKEND_UNAVAILABLE = "workflow_rpc_unavailable";

/** The vault didn't answer: worth another try. */
export const isBackendUnavailable = (error: unknown): boolean =>
  error instanceof Error && error.message.startsWith(BACKEND_UNAVAILABLE);

type WorkflowPorts = typeof WORKFLOW_PORTS;
type PortKind = WorkflowPorts[keyof WorkflowPorts]["kind"];

/** A function's name, of one kind (any kind by default). */
export type PortName<K extends PortKind = PortKind> = {
  [N in keyof WorkflowPorts]: WorkflowPorts[N]["kind"] extends K ? N : never;
}[keyof WorkflowPorts];

export type PortArgs<N extends PortName> = z.input<WorkflowPorts[N]["args"]>;

export type PortResult<N extends PortName> = Awaited<
  ReturnType<WorkflowPorts[N]["run"]>
>;

/** The vault refused the call; `operation` names a batch's failed op. */
export class BackendError extends Error {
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
    this.name = "BackendError";
    this.code = code;
    this.data = data;
    this.operation = operation;
  }
}

/** One op of `Backend.batch`, carrying its function's result type. */
export interface BatchOp<Result = unknown> extends PortOp {
  /** Type only: what the op's function returns. */
  readonly result?: Result;
}

export const op = <N extends PortName<"mutation" | "query">>(
  name: N,
  args: PortArgs<N>
): BatchOp<PortResult<N>> => ({ args, name });

export type BatchResults<Ops extends readonly BatchOp[]> = {
  -readonly [Index in keyof Ops]: Ops[Index] extends BatchOp<infer Result>
    ? Result
    : never;
};

export interface Backend {
  /**
   * Runs the ops in order in one call and one vault transaction, checking
   * the guard once before the first; a failed op refuses the whole batch.
   */
  batch: <const Ops extends readonly BatchOp[]>(
    ops: Ops,
    options?: { guard?: WorkflowRpcGuard }
  ) => Promise<BatchResults<Ops>>;
  call: <N extends PortName>(
    name: N,
    args: PortArgs<N>,
    options?: { guard?: WorkflowRpcGuard }
  ) => Promise<PortResult<N>>;
}

/** An account's vault (src/backend/vault/userVault.ts), as a run sees it. */
export interface VaultWorkflowCalls {
  workflowBatch: (
    vault: string,
    ops: PortOp[],
    guard?: WorkflowRpcGuard
  ) => Promise<unknown[]>;
  workflowCall: (
    vault: string,
    name: string,
    args: unknown,
    guard?: WorkflowRpcGuard
  ) => Promise<unknown>;
}

export interface VaultCallsEnv {
  USER_VAULT?: { getByName: (name: string) => VaultWorkflowCalls };
}

const isActionName = (name: string) =>
  (WORKFLOW_PORTS as Record<string, { kind: string }>)[name]?.kind === "action";

/**
 * The calls for a run's vault. A run without one (started for a backend
 * that is gone) can never reach its data, so each call ends it.
 */
export const createBackend = (
  env: VaultCallsEnv,
  origin: Partial<WorkflowOriginParams>
): Backend => {
  const { vault } = origin;
  const send = async <T>(
    label: string,
    timeoutMs: number,
    request: (stub: VaultWorkflowCalls, name: string) => Promise<T>,
    names?: readonly string[]
  ): Promise<T> => {
    if (!isVaultName(vault)) {
      throw new NonRetryableError("workflow_rpc_no_vault");
    }
    const vaults = env.USER_VAULT;
    if (!vaults) {
      throw new NonRetryableError("vault_gateway_not_configured");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request(vaults.getByName(vault), vault),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
        }),
      ]);
    } catch (error) {
      throw settle(error, label, names);
    } finally {
      clearTimeout(timer);
    }
  };

  const call: Backend["call"] = (name, args, options) =>
    send(
      name,
      isActionName(name) ? ACTION_RPC_TIMEOUT_MS : RPC_TIMEOUT_MS,
      (stub, owner) =>
        stub.workflowCall(owner, name, args ?? {}, options?.guard)
    ) as never;

  const batch: Backend["batch"] = async (ops, options) => {
    // The vault refuses a longer batch.
    if (ops.length === 0 || ops.length > MAX_BATCH_OPS) {
      throw new NonRetryableError(
        `workflow_rpc_batch_size:${String(ops.length)}`
      );
    }
    const names = ops.map((entry) => entry.name);
    return (await send(
      `batch(${names.join(",")})`,
      RPC_TIMEOUT_MS,
      (stub, owner) =>
        stub.workflowBatch(
          owner,
          ops.map(({ args, name }) => ({ args: args ?? {}, name })),
          options?.guard
        ),
      names
    )) as never;
  };

  return { batch, call };
};

/**
 * What a failed call throws: a refused guard ends the run (the card is gone
 * or newer work replaced it, so another try can't land), the vault's own
 * refusal is a `BackendError`, and anything else (the vault didn't answer)
 * is worth another try.
 */
const settle = (
  error: unknown,
  label: string,
  names?: readonly string[]
): Error => {
  const refused =
    error instanceof Error && error.name === "VaultCallError"
      ? (error as Error & { code?: unknown; data?: unknown; index?: unknown })
      : null;
  if (!refused) {
    return new Error(`${BACKEND_UNAVAILABLE}:${label}:${errorMessage(error)}`);
  }
  const index = typeof refused.index === "number" ? refused.index : undefined;
  const failed = index === undefined ? label : `${label}#${String(index)}`;
  const code = typeof refused.code === "string" ? refused.code : undefined;
  if (isWorkflowRpcErrorCode(code)) {
    return new NonRetryableError(`${code}:${failed}`);
  }
  if (index === undefined || !names) {
    return new BackendError(refused.message, code, refused.data);
  }
  // Named in the message too: a Workflow step rethrows only the message,
  // and that is what the run's report carries.
  const operation = `${names[index] ?? label}#${String(index)}`;
  return new BackendError(
    `${refused.message} [batch op ${operation}]`,
    code,
    refused.data,
    operation
  );
};
