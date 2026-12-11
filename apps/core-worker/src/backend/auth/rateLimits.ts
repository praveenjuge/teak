import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import { Effect, Schema } from "effect";
import { Vaults } from "../../services";
import { runRejectingAsThrown } from "../background/causeMessage";
import type { Env } from "../env";
import type { EdgeHandoff } from "./edgeHandoff";

// The public API's request limits in the backend. Each caller's own limit
// (`publicApiRequests`, per API key or Connect client) is exact: a token
// bucket in the caller's vault, charged in a write of its own, for every
// request. The edge proxy's limits come first and are only coarse: the
// Workers Rate Limiting binding counts per location, so a burst can pass it.
// Credentials that don't check out share one coarse limit, `invalidApiAuth`,
// kept by the binding `INVALID_AUTH_LIMITER` instead of one bucket every
// request would contend on; any charge the edge made covers it
// (`EdgeHandoff`), so it isn't charged twice.

export interface RateLimitRefusal {
  body: unknown;
  headers: Record<string, string>;
  retryAt: number | undefined;
  status: 429;
}

/** `RATE_LIMITED_ERROR`, with `buildRateLimitHeaders`. */
export const rateLimited = (
  retryAt: number | undefined,
  limit: number
): RateLimitRefusal => {
  const seconds =
    typeof retryAt === "number" && Number.isFinite(retryAt)
      ? String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)))
      : null;
  return {
    status: 429,
    body: { code: "RATE_LIMITED", error: "Too many requests", retryAt },
    retryAt,
    headers: seconds
      ? {
          "RateLimit-Limit": String(limit),
          "RateLimit-Remaining": "0",
          "RateLimit-Reset": seconds,
          "Retry-After": seconds,
        }
      : {},
  };
};

/** The shared bucket's key (`INVALID_API_AUTH_BUCKET_KEY`). */
const INVALID_API_AUTH_KEY = "public-api-invalid-auth";

/** The invalid-credential limiter's `limit` threw. */
export class InvalidAuthLimiterFailed extends Schema.TaggedError<InvalidAuthLimiterFailed>()(
  "InvalidAuthLimiterFailed",
  { cause: Schema.Defect() }
) {}

/**
 * `limitInvalidApiAuth`, for a credential that didn't check out: null while
 * the shared limit holds, else the refusal to answer instead.
 */
export const invalidAuthLimit = Effect.fn("auth.invalidAuthLimit")(function* (
  env: Env,
  handoff: EdgeHandoff | null
): Effect.fn.Return<RateLimitRefusal | null, InvalidAuthLimiterFailed> {
  const limiter = env.INVALID_AUTH_LIMITER;
  if (!limiter || handoff?.charge) {
    return null;
  }
  const { success } = yield* Effect.tryPromise({
    try: () => limiter.limit({ key: INVALID_API_AUTH_KEY }),
    catch: (cause) => new InvalidAuthLimiterFailed({ cause }),
  });
  return success
    ? null
    : rateLimited(Date.now() + 1000, RATE_LIMIT_CONFIG.invalidApiAuth.capacity);
});

/**
 * `limitApiRequests`: charges one request to its caller's own limit, in
 * their vault. Null while it holds.
 */
export const apiRequestLimit = Effect.fn("auth.apiRequestLimit")(
  function* (caller: { rateLimitKey: string; teakUserId: string }) {
    const vaults = yield* Vaults;
    const result = yield* vaults.call(caller.teakUserId, (vault) =>
      vault.chargeApiRequest(caller.teakUserId, `key:${caller.rateLimitKey}`)
    );
    return result.ok
      ? null
      : rateLimited(
          result.retryAt,
          RATE_LIMIT_CONFIG.publicApiRequests.capacity
        );
  }
);

/** `invalidAuthLimit` as a Promise that rejects as the limiter threw. */
export const limitInvalidAuth = (
  env: Env,
  handoff: EdgeHandoff | null
): Promise<RateLimitRefusal | null> =>
  runRejectingAsThrown(invalidAuthLimit(env, handoff));

/** `apiRequestLimit` as a Promise that rejects as the vault threw. */
export const limitApiRequest = (
  env: Env,
  caller: { rateLimitKey: string; teakUserId: string }
): Promise<RateLimitRefusal | null> =>
  runRejectingAsThrown(
    apiRequestLimit(caller).pipe(Effect.provide(Vaults.layer(env.USER_VAULT)))
  );
