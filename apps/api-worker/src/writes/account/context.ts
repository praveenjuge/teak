import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import type { z } from "zod";
import type { BackgroundContext } from "../../background/context";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
} from "../../reads/context";
import { refuse, type WriteContext } from "../context";

// App functions whose truth is in D1 or another service, not the vault: API
// keys, Save by email's switch, billing links, signed-in devices, connected
// apps and account deletion. Each runs inside the owner's vault Durable
// Object, as card writes do, but as an async handler: it reads and writes D1
// and calls WorkOS or Polar itself, and reaches the vault only through
// `vault()`, a write of its own for what Convex keeps per user (rate-limit
// buckets, the outbox). Convex runs each as one mutation or action; here a
// D1 statement and a vault write commit separately, so each handler orders
// them so a failure leaves nothing half done that a retry can't finish.

/** Deployment values these writes read beyond the reads' own. */
export interface AccountEnv extends ReadEnv {
  POLAR_ACCESS_TOKEN?: string;
  /** `sandbox` or `production`, as Convex's `POLAR_SERVER`. */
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
}

export interface AccountWrite<A = unknown> {
  args: z.ZodType<A>;
  run: (ctx: AccountContext, args: A) => Promise<unknown>;
}

/** An account write with typed arguments. */
export const accountWrite = <S extends z.ZodType>(
  args: S,
  run: (ctx: AccountContext, args: z.infer<S>) => Promise<unknown>
): AccountWrite => ({ args, run: run as AccountWrite["run"] });

export type AccountWrites = Partial<Record<AppApiFunctionName, AccountWrite>>;

/** The signed-in owner (`requireSessionUser`), as Convex refuses one it has none for. */
export const requireOwner = (
  ctx: AccountContext
): { session: SessionCaller; teakUserId: string } => {
  if (!(ctx.session && ctx.teakUserId)) {
    throw refuse("UNAUTHENTICATED", "User must be authenticated");
  }
  return { session: ctx.session, teakUserId: ctx.teakUserId };
};

/** A plain `Error` from a Convex function: the app API's 500, as Convex sends it. */
export const failure = (message: string) => new Error(message);
