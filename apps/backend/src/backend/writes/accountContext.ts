import type { AccountContext } from "../account/context";
import { backgroundContext } from "../background/context";
import type { SessionCaller } from "../reads/context";
import { type PrepareContext, vaultWrite, type WriteStores } from "./run";

/** Who an account write runs for, and the request it came in. */
type AccountPrepare = PrepareContext & {
  requestUrl: string;
  /** A Teak app's signed-in caller; null for a key or Connect token. */
  session: SessionCaller | null;
};

/** What an account write (src/backend/account/context.ts) runs with. */
export const accountContext = (
  stores: WriteStores,
  prepare: AccountPrepare
): AccountContext => {
  const { env, global, now, requestUrl, session, teakUserId } = prepare;
  return {
    background: backgroundContext(stores, env, teakUserId),
    env,
    global,
    now,
    requestUrl,
    session,
    teakUserId,
    read: {
      env,
      global,
      now,
      requestUrl,
      session,
      teakUserId,
      vault: stores.vault,
    },
    writing: (work) => vaultWrite(stores, prepare, work),
  };
};
