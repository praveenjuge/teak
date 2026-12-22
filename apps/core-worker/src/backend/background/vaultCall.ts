import type { Value } from "@teak/api/appApi/wireValue";
import { Effect } from "effect";
import type { WorkflowRpcGuard } from "../../protocol";
import { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { ReadError } from "../reads/appApi";
import { vaultRows } from "../vault/vaultSql";
import type { WriteContext } from "../writes/context";
import { thrownBy } from "./causeMessage";
import type { BackgroundContext } from "./context";

// What a Workflow's call into its account's vault runs with. Each pipeline
// keeps its vault methods in an `RpcTarget` beside its workflow
// (src/workflows/*/vault/rpc.ts), which `UserVault` hands out per run; each
// method is one typed Durable Object RPC call and one vault transaction,
// the run's guard checked first.

export interface VaultCall {
  bg: BackgroundContext;
  guard?: WorkflowRpcGuard;
  settled: Effect.Effect<void>;
}

export class VaultCallError extends Error {
  readonly code: string | undefined;
  readonly data: unknown;
  constructor(
    message: string,
    { code, data }: { code?: string; data?: unknown }
  ) {
    super(message);
    this.name = "VaultCallError";
    this.code = code;
    this.data = data;
  }
}

const refusal = (error: unknown): VaultCallError => {
  if (error instanceof VaultCallError) {
    return error;
  }
  if (error instanceof ReadError) {
    const { data } = error;
    let code: string | undefined;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const field = (data as Record<string, Value>).code;
      code = field === undefined ? undefined : String(field);
    } else if (typeof data === "string") {
      code = data;
    }
    return new VaultCallError(error.message, { code, data });
  }
  return new VaultCallError(
    error instanceof Error ? error.message : String(error),
    {}
  );
};

export const checkGuard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  guard: WorkflowRpcGuard
) {
  const [row] = yield* vaultRows<{ processingRev: number | null }>(
    ctx.vault.sql<{
      processingRev: number | null;
    }>`SELECT processing_rev AS "processingRev" FROM cards WHERE id = ${guard.cardId} LIMIT 1`
  );
  if (!row) {
    return yield* Effect.fail(
      new VaultCallError("card_missing", { code: "card_missing" })
    );
  }
  if ((row.processingRev ?? 0) !== guard.rev) {
    return yield* Effect.fail(
      new VaultCallError("stale_processing_revision", {
        code: "stale_processing_revision",
      })
    );
  }
});

export interface InVaultOptions<P> {
  guarded?: boolean;
  /**
   * Work that waits (D1) before the transaction opens; `work` gets
   * what it answers.
   */
  prepare?: (bg: BackgroundContext) => Effect.Effect<P, unknown>;
}

/**
 * `work` as one write in the vault, after the run's guard when it has one;
 * a refusal fails with a `VaultCallError`. The vault arms its alarm after
 * every call, done or refused.
 */
export const vaultCallWrite = <T, E, P = undefined>(
  call: VaultCall,
  work: (ctx: WriteContext, prepared: P) => Effect.Effect<T, E>,
  { guarded = false, prepare }: InVaultOptions<P> = {}
): Effect.Effect<T, VaultCallError> =>
  Effect.gen(function* () {
    const { guard } = call;
    if (guarded && !guard) {
      return yield* Effect.fail(
        new VaultCallError("This call needs the run's guard", {})
      );
    }
    const prepared = (yield* (
      (prepare?.(call.bg) ?? Effect.void) as Effect.Effect<unknown, unknown>
    ).pipe(
      Effect.catchCause((cause) => Effect.fail(refusal(thrownBy(cause))))
    )) as P;
    return yield* call.bg
      .writing(
        Effect.fnUntraced(function* (ctx) {
          if (guard) {
            yield* checkGuard(ctx, guard);
          }
          return yield* work(ctx, prepared);
        })
      )
      .pipe(
        Effect.mapError((failed) =>
          refusal(
            failed instanceof GlobalDatabaseFailed ? failed.cause : failed
          )
        ),
        Effect.catchDefect((defect) => Effect.fail(refusal(defect)))
      );
  }).pipe(Effect.ensuring(call.settled));

/** `vaultCallWrite` as a Promise; a refusal throws a `VaultCallError`. */
export const inVault = <T, E, P = undefined>(
  call: VaultCall,
  work: (ctx: WriteContext, prepared: P) => Effect.Effect<T, E>,
  options: InVaultOptions<P> = {}
): Promise<T> => Effect.runPromise(vaultCallWrite(call, work, options));

export const guarded = <T, E, P = undefined>(
  call: VaultCall,
  work: (ctx: WriteContext, prepared: P) => Effect.Effect<T, E>,
  options: Omit<InVaultOptions<P>, "guarded"> = {}
): Promise<T> => inVault(call, work, { ...options, guarded: true });
