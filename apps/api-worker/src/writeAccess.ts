import {
  accountBackend,
  hasCloudflareAccounts,
  newAccountBackend,
} from "./router/accounts";

// Whom teak-api takes writes and runs background work for. An account's
// writes are on exactly while the routing table says `cloudflare`
// (src/router/accounts.ts): the move job sets it once the account's copy is
// checked, and a sign-up born here starts with it. `TEAK_API_SERVES_WRITES`
// (`"true"`) turns writes on for every account, which only the local stacks
// set. Work that belongs to no one account (the global crons) follows that
// switch alone.
//
// Inside a vault, background work asks the vault's own mark instead
// (`UserVault.servesAccount`), set in the same step as the row.

interface WriteAccessEnv {
  GLOBAL_DB: D1Database;
  NEW_ACCOUNT_BACKEND?: string;
  TEAK_API_SERVES_WRITES?: string;
}

/** Writes are on for every account (the local stacks). */
export const servesAllWrites = (env: {
  TEAK_API_SERVES_WRITES?: string;
}): boolean => env.TEAK_API_SERVES_WRITES === "true";

/** Writes and background work are on for this account. */
export const servesWritesFor = async (
  env: WriteAccessEnv,
  teakUserId: string | null | undefined
): Promise<boolean> =>
  servesAllWrites(env) ||
  (Boolean(teakUserId) &&
    (await accountBackend(env.GLOBAL_DB, teakUserId as string)) ===
      "cloudflare");

/**
 * Writes may be on for some account: every account here, or at least one
 * on teak-api, or new accounts born here. Checks that need no caller yet
 * answer 501 early when this is false.
 */
export const servesAnyWrites = async (env: WriteAccessEnv): Promise<boolean> =>
  servesAllWrites(env) ||
  newAccountBackend(env) === "cloudflare" ||
  (await hasCloudflareAccounts(env.GLOBAL_DB));
