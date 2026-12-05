import type { ReadEnv } from "../reads/context";
import { servesWritesFor } from "../writeAccess";
import type { WriteContext } from "../writes/context";
import { runWrite, type WriteStores } from "../writes/run";
import type { CoreEnv } from "./core";

// What background work runs with in a vault: a Workflow's gateway call, the
// alarm's jobs (the outbox flush, embeddings, reconcile) and a sweep a cron
// fans out. Unlike a write, it may await: it reaches the Core Worker, D1 and
// other services, and changes the vault only through `write`, each call one
// transaction, as a Convex action calls `runMutation`.

/** The deployment values background work reads beside a write's. */
export interface BackgroundEnv extends ReadEnv, CoreEnv {
  /**
   * Set where backend analytics are captured (`isBackendCaptureEnabled`):
   * without it, the outbox drops its events instead of sending them.
   */
  POSTHOG_PROJECT_TOKEN?: string;
  /** `"true"` where teak-api takes writes and starts background work. */
  TEAK_API_SERVES_WRITES?: string;
  /** The accounts teak-api takes writes for when the switch above is off. */
  TEAK_API_WRITE_ACCOUNTS?: string;
}

/**
 * Background work runs for an account only where its writes do
 * (src/writeAccess.ts).
 */
export const servesBackgroundWork = (
  env: BackgroundEnv,
  teakUserId: string | null | undefined
): boolean => servesWritesFor(env, teakUserId);

export interface BackgroundContext {
  env: BackgroundEnv;
  /** The time now, in ms (background work runs across many writes). */
  now: () => number;
  stores: WriteStores;
  teakUserId: string;
  /** Runs `work` as one write in the vault, as an action's `runMutation`. */
  write: <T>(work: (ctx: WriteContext) => T) => Promise<T>;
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
  write: (work) =>
    runWrite(
      stores,
      { env, global: stores.global, now: now(), teakUserId },
      work
    ),
});
