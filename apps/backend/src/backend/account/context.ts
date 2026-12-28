import { Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services/globalDatabase";
import type { BackgroundContext } from "../background/context";
import type { ReadError } from "../reads/appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
} from "../reads/context";
import { refuse } from "../writes/context";
import type { VaultWork } from "../writes/run";

// App functions whose truth is in D1 or another service, not the vault. Each
// runs in the owner's vault but outside its transaction, and reaches it only
// through `writing()`. A D1 statement and a vault write commit separately, so
// each handler orders them so a failure leaves nothing half done that a retry
// can't finish.

export interface AccountEnv extends ReadEnv {
  POLAR_ACCESS_TOKEN?: string;
  /** `sandbox` or `production`. */
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
  VAULT_BACKUPS?: R2Bucket;
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

export interface AccountContext {
  /**
   * Background work as the signed-in owner: `CORE` ops, D1 ownership
   * and vault writes, as an action reaches them. Absent signed out.
   */
  background?: BackgroundContext;
  env: AccountEnv;
  global: GlobalDb;
  now: number;
  read: ReadContext;
  requestUrl: string;
  /** The verified session; null for a signed-out call. */
  session: SessionCaller | null;
  teakUserId: string | null;
  /**
   * A write in the owner's vault: refused signed out, failing with D1's
   * error when the write's own D1 reads fail, or with what `work` refuses.
   */
  writing: <A, E>(
    work: VaultWork<A, E>
  ) => Effect.Effect<A, E | ReadError | GlobalDatabaseFailed>;
}

/** The signed-in owner (`requireSessionUser`); refuses a call with none. */
export const owner = (
  ctx: AccountContext
): Effect.Effect<{ session: SessionCaller; teakUserId: string }, ReadError> =>
  ctx.session && ctx.teakUserId
    ? Effect.succeed({ session: ctx.session, teakUserId: ctx.teakUserId })
    : Effect.fail(refuse("UNAUTHENTICATED", "User must be authenticated"));

export const failure = (message: string) => new Error(message);
