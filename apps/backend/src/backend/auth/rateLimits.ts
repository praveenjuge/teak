import { RATE_LIMIT_CONFIG } from "@teak/shared/service/rateLimits";
import { Clock, Effect, Schema } from "effect";
import { Vaults } from "../../services";
import type { Env } from "../env";
import type { EdgeHandoff } from "./edgeHandoff";

// The public API's request limits. Each caller's own limit is an exact token
// bucket in their vault, charged by the call that does the work, or alone
// (`chargeRequest`) when the Worker answers itself. The edge's limits come
// first and are coarse: its binding counts per location.
//
// Bad credentials share one coarse limit kept by a binding, since every request
// would contend on one bucket; any charge the edge made covers it.

export interface RateLimitRefusal {
  body: unknown;
  headers: Record<string, string>;
  retryAt: number | undefined;
  status: 429;
}

export const rateLimited = (
  retryAt: number | undefined,
  limit: number,
  now: number
): RateLimitRefusal => {
  const seconds =
    typeof retryAt === "number" && Number.isFinite(retryAt)
      ? String(Math.max(1, Math.ceil((retryAt - now) / 1000)))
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
  const now = yield* Clock.currentTimeMillis;
  return success
    ? null
    : rateLimited(now + 1000, RATE_LIMIT_CONFIG.invalidApiAuth.capacity, now);
});

/** The caller's own request limit is spent, so its request did nothing. */
export class ApiRequestLimited extends Schema.TaggedError<ApiRequestLimited>()(
  "ApiRequestLimited",
  { retryAt: Schema.UndefinedOr(Schema.Number) }
) {
  /** The 429 `/v1` answers. */
  refusal(now: number) {
    return rateLimited(
      this.retryAt,
      RATE_LIMIT_CONFIG.publicApiRequests.capacity,
      now
    );
  }
}

/** The bucket a caller's requests are charged to in its vault. */
export const requestBucket = (caller: { rateLimitKey: string }): string =>
  `key:${caller.rateLimitKey}`;

/** Charges a request that needs nothing else of the vault. */
export const chargeRequest = Effect.fn("auth.chargeRequest")(
  function* (caller: { rateLimitKey: string; teakUserId: string }) {
    const vaults = yield* Vaults;
    const spent = yield* vaults.call(caller.teakUserId, (vault) =>
      vault.chargeApiRequest(caller.teakUserId, requestBucket(caller))
    );
    if (!spent.ok) {
      return yield* new ApiRequestLimited({ retryAt: spent.retryAt });
    }
  }
);
