import { APP_API_PATH_PREFIX } from "@teak/convex/shared/appApiContract";
import { bearerCredentialKind, parseBearer } from "@teak/convex/shared/bearer";
import { type AccountRouteKey, sha256Hex } from "@teak/files-protocol";
import type { EdgeIdentity } from "./edgeIdentity";
import { isMcpPathname } from "./mcpEdge";

// What names a request's account, for the routing table
// (src/edge/accountRouteCache.ts answers which backend serves it).

/** The `sub` of a JWT's payload, unverified: it only picks the backend. */
export const jwtSubject = (token: string): string | null => {
  const payload = token.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const json = atob(payload.replace(/-/gu, "+").replace(/_/gu, "/"));
    const { sub } = JSON.parse(json) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
};

/**
 * What names the request's account. An owner the edge resolved (its rate
 * limit identity) is trusted; otherwise the credential picks the account
 * unverified, and the backend it reaches checks it as always. A route only
 * chooses where a request goes, never what it may do.
 */
export const accountRouteKey = async (
  request: Request,
  upstreamPath: string,
  identity: EdgeIdentity | undefined
): Promise<AccountRouteKey> => {
  if (identity?.key.startsWith("user:")) {
    return { teakUserId: identity.key.slice("user:".length) };
  }
  if (identity?.key.startsWith("workos:")) {
    return { workosUserId: identity.key.slice("workos:".length) };
  }
  const token = parseBearer(request.headers.get("authorization"));
  const kind = bearerCredentialKind(token);
  if (token && kind === "api_key") {
    return { apiKeyHash: await sha256Hex(token) };
  }
  const accountPath =
    upstreamPath.startsWith(APP_API_PATH_PREFIX) ||
    upstreamPath.startsWith("/v1") ||
    isMcpPathname(upstreamPath);
  const subject =
    token && kind !== "malformed" && accountPath ? jwtSubject(token) : null;
  return subject ? { workosUserId: subject } : { none: true };
};
