import { Effect } from "effect";
import * as RateLimiter from "effect/persistence/RateLimiter";

/**
 * The background's own budget of Teak API requests. The API allows 120 a
 * minute per user; every request takes a token from a bucket that refills at
 * that rate, and the saved-page badge backs off well before it runs dry so
 * saves and the popup keep their share.
 */
const API_LIMIT_PER_MINUTE = 120;
const KEY = "teak-api";

// The memory store is synchronous, so the counts read without a fiber hop. An
// MV3 worker that is shut down starts with a full bucket, as Teak's does.
const limiter = Effect.runSync(
  RateLimiter.make.pipe(Effect.provide(RateLimiter.layerStoreMemory))
);

const take = (tokens: number) =>
  Effect.runSync(
    limiter.consume({
      algorithm: "token-bucket",
      key: KEY,
      limit: API_LIMIT_PER_MINUTE,
      onExceeded: "delay",
      tokens,
      window: "1 minute",
    })
  );

export function recordApiRequest() {
  take(1);
}

/** About how many requests the last minute spent of the API's budget. */
export function apiRequestsInLastMinute() {
  return Math.max(0, Math.round(API_LIMIT_PER_MINUTE - take(0).remaining));
}
