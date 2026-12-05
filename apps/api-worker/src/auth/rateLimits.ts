import { RATE_LIMIT_CONFIG } from "@teak/convex/shared/rateLimits";
import {
  buildEdgeRateLimitSigningPayload,
  EDGE_RATE_LIMIT_HEADER,
  EDGE_RATE_LIMIT_MAX_TTL_SECONDS,
  type EdgeRateLimitCharge,
  parseEdgeRateLimitAttestation,
  sha256Hex,
  verifySignature,
} from "@teak/files-protocol";
import type { Env } from "../env";
import { vaultFor } from "../vault/userVault";
import { servesAnyWrites, servesWritesFor } from "../writeAccess";

// The public API's request limits on teak-api, as `publicApi/http/auth.ts`
// and `rateLimiter.ts` keep them on Convex. Each caller's own limit
// (`publicApiRequests`, per API key or Connect client) is exact: a token
// bucket in the caller's vault, charged in a write of its own. Credentials
// that don't check out share one coarse limit, `invalidApiAuth`, kept by the
// Workers Rate Limiting binding `INVALID_AUTH_LIMITER` instead of one bucket
// every request would contend on. The edge proxy charges its own limits
// first and says so in a signed header; an owner charge covers the caller's
// limit, and any charge covers the invalid-credential one, so neither is
// charged twice. Shadow reads and a teak-api that takes no writes charge
// nothing.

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

/**
 * `edgeRateLimitCharge`: which of its limits the edge proxy charged this
 * request to, from its signed header, or null.
 */
export const edgeRateLimitCharge = async (
  env: Pick<Env, "FILES_SIGNING_SECRET">,
  request: Request
): Promise<EdgeRateLimitCharge | null> => {
  const secret = env.FILES_SIGNING_SECRET;
  const authorization = request.headers.get("authorization");
  const attestation = parseEdgeRateLimitAttestation(
    request.headers.get(EDGE_RATE_LIMIT_HEADER)
  );
  if (!(secret && authorization && attestation)) {
    return null;
  }
  const credentialSha256 = await sha256Hex(authorization);
  for (const charge of ["owner", "unknown_credential"] as const) {
    const check = await verifySignature(secret, {
      expiresAt: attestation.expiresAt,
      maxTtlSeconds: EDGE_RATE_LIMIT_MAX_TTL_SECONDS,
      payload: (expiresAt) =>
        buildEdgeRateLimitSigningPayload({
          charge,
          credentialSha256,
          expiresAt,
        }),
      signature: attestation.signature,
    });
    if (check.ok) {
      return charge;
    }
  }
  return null;
};

/** The shared bucket's key (`INVALID_API_AUTH_BUCKET_KEY`). */
const INVALID_API_AUTH_KEY = "public-api-invalid-auth";

/**
 * `limitInvalidApiAuth`, for a credential that didn't check out: null while
 * the shared limit holds, else the refusal to answer instead.
 */
export const limitInvalidAuth = async (
  env: Env,
  request: Request
): Promise<RateLimitRefusal | null> => {
  const limiter = env.INVALID_AUTH_LIMITER;
  if (!(limiter && (await servesAnyWrites(env)))) {
    return null;
  }
  if ((await edgeRateLimitCharge(env, request)) !== null) {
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
  request: Request,
  caller: { rateLimitKey: string; teakUserId: string }
): Promise<RateLimitRefusal | null> => {
  if (!(await servesWritesFor(env, caller.teakUserId))) {
    return null;
  }
  if ((await edgeRateLimitCharge(env, request)) === "owner") {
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
