import { Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services/globalDatabase";
import type { ReadError } from "../reads/appApi";
import type { ReadEnv } from "../reads/context";
import { type VaultWork, vaultWrite, type WriteStores } from "../writes/run";
import type { CoreEnv } from "./core";

// What background work runs with in a vault: a Workflow's call, the
// alarm's jobs (the outbox flush, embeddings, reconcile) and a sweep a cron
// fans out. Unlike a write, it may await: it reaches the Core Worker, D1 and
// other services, and changes the vault only through `writing`, each call one
// transaction.

export interface BackgroundEnv extends ReadEnv, CoreEnv {
  /**
   * Set where backend analytics are captured (`isBackendCaptureEnabled`):
   * without it, the outbox drops its events instead of sending them.
   */
  POSTHOG_PROJECT_TOKEN?: string;
}

export interface BackgroundContext {
  env: BackgroundEnv;
  now: () => number;
  stores: WriteStores;
  teakUserId: string;
  /** One write in the vault, in one transaction. */
  writing: <A, E>(
    work: VaultWork<A, E>
  ) => Effect.Effect<A, E | GlobalDatabaseFailed | ReadError>;
}

export const backgroundContext = (
  stores: WriteStores,
  env: BackgroundEnv,
  teakUserId: string,
  now: () => number = Date.now
): BackgroundContext => ({
  env,
  now,
  stores,
  teakUserId,
  writing: (work) =>
    Effect.suspend(() =>
      vaultWrite(
        stores,
        { env, global: stores.global, now: now(), teakUserId },
        work
      )
    ),
});
