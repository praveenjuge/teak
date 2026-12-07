import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import type { Env } from "../env";
import { vaultFor } from "../vault/userVault";
import type { EdgeHandoff } from "./edgeHandoff";

// The public API's request limits in the backend. Each caller's own limit
// (`publicApiRequests`, per API key or Connect client) is exact: a token
// bucket in the caller's vault, charged in a write of its own. Credentials
// that don't check out share one coarse limit, `invalidApiAuth`, kept by the
// Workers Rate Limiting binding `INVALID_AUTH_LIMITER` instead of one bucket
// every request would contend on. The edge proxy charges its own limits
// first and hands over which (`EdgeHandoff`); an owner charge covers the
// caller's limit, and any charge covers the invalid-credential one, so
// neither is charged twice.

export interface RateLimitRefusal {
  body: unknown;
  headers: Record<string, string>;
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

/**
 * `limitInvalidApiAuth`, for a credential that didn't check out: null while
 * the shared limit holds, else the refusal to answer instead.
 */
export const limitInvalidAuth = async (
  env: Env,
  handoff: EdgeHandoff | null
): Promise<RateLimitRefusal | null> => {
  const limiter = env.INVALID_AUTH_LIMITER;
  if (!limiter || handoff?.charge) {
    return null;
  }
  const { success } = await limiter.limit({ key: INVALID_API_AUTH_KEY });
  return success
    ? null
    : rateLimited(Date.now() + 1000, RATE_LIMIT_CONFIG.invalidApiAuth.capacity);
};

/**
 * `limitApiRequests`: charges one request to its caller's own limit, in
 * their vault, unless the edge charged it already. Null while it holds.
 */
export const limitApiRequest = async (
  env: Env,
  caller: { rateLimitKey: string; teakUserId: string },
  handoff: EdgeHandoff | null
): Promise<RateLimitRefusal | null> => {
  if (handoff?.charge === "owner") {
    return null;
  }
  const result = await vaultFor(env, caller.teakUserId).chargeApiRequest(
    caller.teakUserId,
    `key:${caller.rateLimitKey}`
  );
  return result.ok
    ? null
    : rateLimited(result.retryAt, RATE_LIMIT_CONFIG.publicApiRequests.capacity);
};
