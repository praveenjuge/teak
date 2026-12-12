import { NonRetryableError } from "cloudflare:workflows";
import { Effect } from "effect";
import type { completeRun } from "../backend/background/dispatch";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import {
  isVaultName,
  isWorkflowRpcErrorCode,
  type WorkflowOriginParams,
  type WorkflowRpcGuard,
} from "../protocol";
import type { CardProcessingVault } from "./cardProcessing/vault/rpc";
import type { ExportVault } from "./export/vault/rpc";
import type { ImportVault } from "./import/vault/rpc";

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

// A pipelined RPC stub can resolve after timeout. Release it when it arrives
// without making the caller wait on a second, potentially stalled RPC.
const dispose = (target: unknown) =>
  tryCall({
    try: () => target as Partial<Disposable> | PromiseLike<Partial<Disposable>>,
    catch: () => "unavailable" as const,
  }).pipe(
    Effect.flatMap((stub) => Effect.try(() => stub?.[Symbol.dispose]?.())),
    Effect.ignore,
    Effect.forkDetach,
    Effect.asVoid
  );

/**
 * The calls for a run's vault. A run without one (started for a backend
 * that is gone) can never reach its data, so each call ends it.
 */
export const createBackend = (
  env: VaultCallsEnv,
  origin: Partial<WorkflowOriginParams>
): Backend => {
  const { vault } = origin;
  const send = <T>(
    label: string,
    request: (
      stub: VaultWorkflowCalls,
      owner: string
    ) => Effect.Effect<T, Error>
  ): Promise<T> =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (!isVaultName(vault)) {
          return yield* Effect.fail(
            new NonRetryableError("workflow_rpc_no_vault")
          );
        }
        const vaults = env.USER_VAULT;
        if (!vaults) {
          return yield* Effect.fail(
            new NonRetryableError("vault_binding_not_configured")
          );
        }
        const stub = yield* Effect.try({
          try: () => vaults.getByName(vault),
          catch: (error) => settle(error, label),
        });
        return yield* request(stub, vault).pipe(
          Effect.timeoutOrElse({
            duration: RPC_TIMEOUT_MS,
            orElse: () => Effect.fail(settle(new Error("timed out"), label)),
          })
        );
      })
    );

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
              send(method, (stub, owner) =>
                Effect.acquireUseRelease(
                  Effect.try({
                    try: () =>
                      open(stub, owner) as Record<
                        string,
                        (...params: unknown[]) => Promise<unknown>
                      >,
                    catch: (error) => settle(error, method),
                  }),
                  (target) =>
                    Effect.tryPromise({
                      try: () => {
                        const call = target[method];
                        if (typeof call !== "function") {
                          throw new NonRetryableError(
                            `workflow_rpc_unknown:${method}`
                          );
                        }
                        return Reflect.apply(call, target, args);
                      },
                      catch: (error) => settle(error, method),
                    }),
                  dispose
                )
              )
          : undefined,
    });

  return {
    cardProcessing: (options) =>
      remote<CardProcessingVault>((stub, owner) =>
        stub.cardProcessing(owner, options?.guard)
      ),
    completeDispatch: (args) =>
      send("completeDispatch", (stub, owner) =>
        Effect.tryPromise({
          try: () => stub.completeDispatch(owner, args),
          catch: (error) => settle(error, "completeDispatch"),
        })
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
