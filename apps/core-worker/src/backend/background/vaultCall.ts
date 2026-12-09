import type { Value } from "@teak/shared/wireValue";
import { eq } from "drizzle-orm";
import type { WorkflowRpcGuard } from "../../protocol";
import { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { BackgroundContext } from "./context";

// What a Workflow's call into its account's vault runs with. Each pipeline
// keeps its vault methods in an `RpcTarget` beside its workflow
// (src/workflows/*/vault/rpc.ts), which `UserVault` hands out per run; each
// method is one typed Durable Object RPC call and one vault transaction,
// the run's guard checked first.

export interface VaultCall {
  /** The context a call runs with in the vault. */
  bg: BackgroundContext;
  /** Set for a card-processing run: every write checks it first. */
  guard?: WorkflowRpcGuard;
  /** After every call, done or refused: the vault arms its alarm. */
  settled: () => Promise<void>;
}

/**
 * Why the vault refused a call, as it crosses RPC: Workers RPC keeps an
 * error's own properties but not its class, so the caller reads `name` and
 * `code`.
 */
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

/** A refusal's code and data (a `ReadError`'s), or an error's message. */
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

/**
 * The card still exists and is on the run's processing revision, else the
 * write is refused (`WORKFLOW_RPC_ERROR_CODES`) and the run ends as skipped.
 */
export const checkGuard = (ctx: WriteContext, guard: WorkflowRpcGuard) => {
  const [row] = ctx.vault
    .select({ processingRev: cards.processingRev })
    .from(cards)
    .where(eq(cards.id, guard.cardId))
    .limit(1)
    .all();
  if (!row) {
    throw new VaultCallError("card_missing", { code: "card_missing" });
  }
  if ((row.processingRev ?? 0) !== guard.rev) {
    throw new VaultCallError("stale_processing_revision", {
      code: "stale_processing_revision",
    });
  }
};

export interface InVaultOptions<P> {
  /** The run's guard is required: a call without one is refused. */
  guarded?: boolean;
  /**
   * Work that must await (D1) before the transaction opens; `work` gets
   * what it answers.
   */
  prepare?: (bg: BackgroundContext) => Promise<P>;
}

/**
 * Runs `work` as one write in the vault, after the run's guard when it has
 * one; a refusal throws a `VaultCallError`.
 */
export const inVault = async <T, P = undefined>(
  call: VaultCall,
  work: (ctx: WriteContext, prepared: P) => T,
  { guarded = false, prepare }: InVaultOptions<P> = {}
): Promise<T> => {
  try {
    const { guard } = call;
    if (guarded && !guard) {
      throw new VaultCallError("This call needs the run's guard", {});
    }
    const prepared = (await prepare?.(call.bg)) as P;
    return await call.bg.write((ctx) => {
      if (guard) {
        checkGuard(ctx, guard);
      }
      return work(ctx, prepared);
    });
  } catch (error) {
    throw refusal(error);
  } finally {
    await call.settled();
  }
};

/** `inVault` for a write that needs the run's guard. */
export const guarded = <T, P = undefined>(
  call: VaultCall,
  work: (ctx: WriteContext, prepared: P) => T,
  options: Omit<InVaultOptions<P>, "guarded"> = {}
): Promise<T> => inVault(call, work, { ...options, guarded: true });
