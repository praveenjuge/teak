// Whom teak-api takes writes and runs background work for. Two switches:
// `TEAK_API_SERVES_WRITES` (`"true"`) turns them on for every account, which
// only the local stacks set; `TEAK_API_WRITE_ACCOUNTS`, a comma-separated
// list of Teak user IDs, turns them on for those accounts alone, so a
// deployed teak-api that is otherwise dark can run a test account end to end
// while every other account stays on Convex. Never list a shadowed account:
// its vault is a copy of Convex that the shadow refresh rewrites (and skips
// while it is listed). Work that belongs to no one account (sign-in's
// bootstrap, Polar's webhooks, the global crons) follows the first switch
// only.

interface WriteAccessEnv {
  TEAK_API_SERVES_WRITES?: string;
  TEAK_API_WRITE_ACCOUNTS?: string;
}

/** Writes are on for every account (the local stacks). */
export const servesAllWrites = (env: WriteAccessEnv): boolean =>
  env.TEAK_API_SERVES_WRITES === "true";

/** The accounts `TEAK_API_WRITE_ACCOUNTS` names. */
export const writeAccounts = (env: WriteAccessEnv): ReadonlySet<string> =>
  new Set(
    (env.TEAK_API_WRITE_ACCOUNTS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
  );

/** Writes and background work are on for this account. */
export const servesWritesFor = (
  env: WriteAccessEnv,
  teakUserId: string | null | undefined
): boolean =>
  servesAllWrites(env) ||
  (Boolean(teakUserId) && writeAccounts(env).has(teakUserId as string));

/** Writes are on for at least one account. */
export const servesAnyWrites = (env: WriteAccessEnv): boolean =>
  servesAllWrites(env) || writeAccounts(env).size > 0;
