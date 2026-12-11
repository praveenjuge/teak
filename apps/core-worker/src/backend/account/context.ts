import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { Cause, Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import type { AppArgs, ReadError } from "../reads/appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
} from "../reads/context";
import { refuse, type WriteContext } from "../writes/context";

// App functions whose truth is in D1 or another service, not the vault: API
// keys, Save by email's switch, billing links, signed-in devices, connected
// apps and account deletion. Each runs inside the owner's vault Durable Object,
// as card writes do, but as an async handler: it reads and writes D1 and calls
// WorkOS or Polar itself, and reaches the vault only through `vault()`, a write
// of its own for what is kept per user (rate-limit buckets, the outbox). A D1
// statement and a vault write commit separately, so each handler orders them so
// a failure leaves nothing half done that a retry can't finish.

/** Deployment values these writes read beyond the reads' own. */
export interface AccountEnv extends ReadEnv {
  POLAR_ACCESS_TOKEN?: string;
  /** `sandbox` or `production`. */
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
  /** Where the vault's backups are, which deletion removes. */
  VAULT_BACKUPS?: R2Bucket;
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

export interface AccountContext {
  /**
   * Background work as the signed-in owner: Core Worker ops, D1 ownership
   * and vault writes, as an action reaches them. Absent signed out.
   */
  background?: BackgroundContext;
  /** A D1 statement (or several) on `global`, failing with D1's error. */
  d1: <T>(
    run: (db: GlobalDb) => PromiseLike<T>
  ) => Effect.Effect<T, GlobalDatabaseFailed>;
  env: AccountEnv;
  global: GlobalDb;
  now: number;
  /** The owner's reads, for answers built as the ported reads build them. */
  read: ReadContext;
  requestUrl: string;
  /** The verified session; null for a signed-out call. */
  session: SessionCaller | null;
  /** The session's Teak owner; null when it resolves to none. */
  teakUserId: string | null;
  /** Runs `work` as one write in the owner's vault. */
  vault: <T>(work: (ctx: WriteContext) => T) => Promise<T>;
  /**
   * `vault` as an Effect: refused signed out, failing with D1's error when
   * the write's own D1 reads fail; what `work` throws is a defect.
   */
  writing: <T>(
    work: (ctx: WriteContext) => T
  ) => Effect.Effect<T, ReadError | GlobalDatabaseFailed>;
}

/** What an account write answers with: a Promise, or a program. */
export type AccountOutcome = Promise<unknown> | Effect.Effect<unknown, unknown>;

export interface AccountWrite<A = unknown> {
  args: AppArgs<A>;
  run: (ctx: AccountContext, args: A) => AccountOutcome;
}

/** An account write with typed arguments. */
export const accountWrite = <S extends AppArgs<unknown>>(
  args: S,
  run: (ctx: AccountContext, args: S["Type"]) => AccountOutcome
): AccountWrite => ({ args, run: run as AccountWrite["run"] });

/**
 * An account write's handler run as an Effect: its result, or what it
 * failed with or threw, D1's own error standing for `GlobalDatabaseFailed`.
 */
export const accountWriteRun = <A>(
  write: AccountWrite<A>,
  ctx: AccountContext,
  args: A
): Effect.Effect<unknown, unknown> =>
  Effect.suspend(() => {
    const outcome = write.run(ctx, args);
    return Effect.isEffect(outcome)
      ? outcome
      : Effect.tryPromise({ try: () => outcome, catch: (error) => error });
  }).pipe(
    // A tagged error that only wraps what a binding or client threw
    // (`GlobalDatabaseFailed`, `PolarCallFailed`) stands for that.
    Effect.mapError((error) => thrownBy(Cause.fail(error))),
    Effect.catchDefect((defect) => Effect.fail(defect))
  );

export type AccountWrites = Partial<Record<AppApiFunctionName, AccountWrite>>;

/** The signed-in owner (`requireSessionUser`); refuses a call with none. */
export const requireOwner = (
  ctx: AccountContext
): { session: SessionCaller; teakUserId: string } => {
  if (!(ctx.session && ctx.teakUserId)) {
    throw refuse("UNAUTHENTICATED", "User must be authenticated");
  }
  return { session: ctx.session, teakUserId: ctx.teakUserId };
};

/** `requireOwner` as an Effect, failing with the refusal. */
export const owner = (
  ctx: AccountContext
): Effect.Effect<{ session: SessionCaller; teakUserId: string }, ReadError> =>
  ctx.session && ctx.teakUserId
    ? Effect.succeed({ session: ctx.session, teakUserId: ctx.teakUserId })
    : Effect.fail(refuse("UNAUTHENTICATED", "User must be authenticated"));

/** A plain `Error`: the app API answers it with a 500. */
export const failure = (message: string) => new Error(message);
