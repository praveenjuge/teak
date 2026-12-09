import { NonRetryableError } from "cloudflare:workflows";
import type { completeRun } from "../backend/background/dispatch";
import type { ExportVault } from "../backend/background/exports/rpc";
import type { ImportVault } from "../backend/background/imports/rpc";
import type { CardProcessingVault } from "../backend/background/processing/rpc";
import { errorMessage } from "../errors";
import {
  isVaultName,
  isWorkflowRpcErrorCode,
  type WorkflowOriginParams,
  type WorkflowRpcGuard,
} from "../protocol";

// A run's calls into its account's vault: typed Durable Object RPC on
// `USER_VAULT`. The vault hands each pipeline an `RpcTarget` of its methods
// (`UserVault.cardProcessing`, `imports`, `exports`), and each method is one
// call and one vault transaction.

const RPC_TIMEOUT_MS = 60_000;

const BACKEND_UNAVAILABLE = "workflow_rpc_unavailable";

/** The vault didn't answer: worth another try. */
export const isBackendUnavailable = (error: unknown): boolean =>
  error instanceof Error && error.message.startsWith(BACKEND_UNAVAILABLE);

/** The vault refused the call. */
export class BackendError extends Error {
  readonly code: string | undefined;
  readonly data: unknown;
  constructor(message: string, code?: string, data?: unknown) {
    super(message);
    this.name = "BackendError";
    this.code = code;
    this.data = data;
  }
}

/** A vault `RpcTarget`'s methods, as its stub answers them. */
export type Remote<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown
    ? K
    : never]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

export type CompleteDispatchArgs = Parameters<typeof completeRun>[1];

export interface Backend {
  /** A card-processing run's calls; with `guard`, every call checks it. */
  cardProcessing: (options?: {
    guard?: WorkflowRpcGuard;
  }) => Remote<CardProcessingVault>;
  completeDispatch: (args: CompleteDispatchArgs) => Promise<null>;
  exports: () => Remote<ExportVault>;
  imports: () => Remote<ImportVault>;
}

/** An account's vault (src/backend/vault/userVault.ts), as a run sees it. */
export interface VaultWorkflowCalls {
  cardProcessing: (
    vault: string,
    guard?: WorkflowRpcGuard
  ) => Remote<CardProcessingVault>;
  completeDispatch: (
    vault: string,
    args: CompleteDispatchArgs
  ) => Promise<null>;
  exports: (vault: string) => Remote<ExportVault>;
  imports: (vault: string) => Remote<ImportVault>;
}

export interface VaultCallsEnv {
  USER_VAULT?: { getByName: (name: string) => VaultWorkflowCalls };
}

/** Lets the vault drop the `RpcTarget` a call was made on. */
const dispose = (target: unknown) => {
  Promise.resolve(target)
    .then((stub) =>
      (stub as Partial<Disposable> | undefined)?.[Symbol.dispose]?.()
    )
    .catch(() => undefined);
};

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
    request: (stub: VaultWorkflowCalls, owner: string) => Promise<T>
  ): Promise<T> => {
    if (!isVaultName(vault)) {
      throw new NonRetryableError("workflow_rpc_no_vault");
    }
    const vaults = env.USER_VAULT;
    if (!vaults) {
      throw new NonRetryableError("vault_binding_not_configured");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request(vaults.getByName(vault), vault),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("timed out")),
            RPC_TIMEOUT_MS
          );
        }),
      ]);
    } catch (error) {
      throw settle(error, label);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Each method of a pipeline's vault target, sent as one pipelined call:
   * the target is opened, called and dropped together.
   */
  const remote = <T extends object>(
    open: (stub: VaultWorkflowCalls, owner: string) => unknown
  ): Remote<T> =>
    new Proxy({} as Remote<T>, {
      get: (_target, method) =>
        typeof method === "string"
          ? (...args: unknown[]) =>
              send(method, (stub, owner) => {
                const target = open(stub, owner) as Record<
                  string,
                  (...params: unknown[]) => Promise<unknown>
                >;
                const call = target[method];
                if (typeof call !== "function") {
                  dispose(target);
                  throw new NonRetryableError(`workflow_rpc_unknown:${method}`);
                }
                return (
                  Reflect.apply(call, target, args) as Promise<unknown>
                ).finally(() => dispose(target));
              })
          : undefined,
    });

  return {
    cardProcessing: (options) =>
      remote<CardProcessingVault>((stub, owner) =>
        stub.cardProcessing(owner, options?.guard)
      ),
    completeDispatch: (args) =>
      send("completeDispatch", (stub, owner) =>
        stub.completeDispatch(owner, args)
      ),
    exports: () => remote<ExportVault>((stub, owner) => stub.exports(owner)),
    imports: () => remote<ImportVault>((stub, owner) => stub.imports(owner)),
  };
};

/**
 * What a failed call throws: a refused guard ends the run (the card is gone
 * or newer work replaced it, so another try can't land), the vault's own
 * refusal is a `BackendError`, and anything else (the vault didn't answer)
 * is worth another try.
 */
const settle = (error: unknown, label: string): Error => {
  if (error instanceof NonRetryableError) {
    return error;
  }
  const refused =
    error instanceof Error && error.name === "VaultCallError"
      ? (error as Error & { code?: unknown; data?: unknown })
      : null;
  if (!refused) {
    return new Error(`${BACKEND_UNAVAILABLE}:${label}:${errorMessage(error)}`);
  }
  const code = typeof refused.code === "string" ? refused.code : undefined;
  if (isWorkflowRpcErrorCode(code)) {
    return new NonRetryableError(`${code}:${label}`);
  }
  return new BackendError(refused.message, code, refused.data);
};
