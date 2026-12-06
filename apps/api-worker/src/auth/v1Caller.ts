import { bearerCredentialKind, parseBearer } from "@teak/convex/shared/bearer";
import type { WorkosResource } from "@teak/convex/shared/workosConnectTokens";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import {
  API_KEY_ACCESS,
  storedOwnerIsLive,
  validateKey,
} from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import { checkConnectToken } from "./connect";

// Who a `/v1` or `/mcp` request is for (`publicApi/http/auth.ts`). An API
// key is checked against the hashes in D1 `api_keys` (src/global/apiKeys.ts):
// a key that is live, a live secret key with full access, of an owner who is
// live. A WorkOS Connect (OAuth) token is checked for the resource it was
// asked for, `api` or `mcp` (src/auth/connect.ts). The per-owner and
// invalid-credential rate limits are charged by the caller.

/** The client behind a public API call: `cardSourceForCaller`. */
export type ApiCardSource = "api" | "mcp" | "cli" | "raycast" | "extension";

export interface V1Caller {
  cardSource: ApiCardSource;
  /**
   * The `publicApiRequests` key the call is charged to, as Convex keys it:
   * `component:<keyId>` for an API key, `workos:<clientId>:<teakUserId>`
   * (`workosRateLimitKey`) for a Connect token.
   */
  rateLimitKey: string;
  teakUserId: string;
}

export interface V1Refusal {
  body: unknown;
  headers: Record<string, string>;
  status: number;
}

const refusal = (status: number, code: string, error: string): V1Refusal => ({
  status,
  body: { code, error },
  headers: {},
});

const INVALID_API_KEY = () =>
  refusal(401, "INVALID_API_KEY", "Invalid or revoked API key");

/**
 * `validateComponentApiKey`: the owner of a live API key, or null for a key
 * D1 doesn't hold or won't accept.
 */
const keyOwner = async (
  env: Env,
  token: string
): Promise<{ keyId?: string; teakUserId: string | null }> => {
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  const key = await validateKey(db, token, Date.now());
  if (!key) {
    return { teakUserId: null };
  }
  const usable =
    key.type === "secret" &&
    key.env === "live" &&
    key.scopes.includes(API_KEY_ACCESS) &&
    (await storedOwnerIsLive(db, key.ownerId));
  return { keyId: key.keyId, teakUserId: usable ? key.ownerId : null };
};

/**
 * The caller of `request` for `resource` (`withAuthorizedUser`), or its
 * refusal: an API key from D1, or a Connect token.
 */
export const authorizeV1 = async (
  env: Env,
  request: Request,
  resource: WorkosResource = "api"
): Promise<V1Caller | V1Refusal> => {
  const token = parseBearer(request.headers.get("Authorization"));
  const kind = bearerCredentialKind(token);
  if (!token) {
    return refusal(
      401,
      "UNAUTHORIZED",
      "Missing or invalid Authorization header"
    );
  }
  if (kind === "malformed") {
    return INVALID_API_KEY();
  }
  if (kind === "workos_connect") {
    const checked = await checkConnectToken(
      env,
      drizzle(env.GLOBAL_DB, { schema: globalSchema }),
      token,
      { resource }
    );
    if (checked.status === "ok") {
      return {
        cardSource: cardSourceFor(env, checked.clientId, resource),
        rateLimitKey: `workos:${checked.clientId}:${checked.teakUserId}`,
        teakUserId: checked.teakUserId,
      };
    }
    return checked.unconfigured
      ? refusal(500, "INTERNAL_ERROR", "Failed to authorize request")
      : refusal(401, "UNAUTHORIZED", "Invalid or expired access token");
  }
  const owner = await keyOwner(env, token);
  if (owner.teakUserId) {
    return {
      cardSource: cardSourceFor(env, undefined, resource),
      rateLimitKey: `component:${owner.keyId}`,
      teakUserId: owner.teakUserId,
    };
  }
  return INVALID_API_KEY();
};

/**
 * `cardSourceForCaller`: `mcp` on the MCP server, Teak's own OAuth clients by
 * client ID, else `api`.
 */
const cardSourceFor = (
  env: Env,
  clientId: string | undefined,
  resource: WorkosResource
): ApiCardSource => {
  if (resource === "mcp") {
    return "mcp";
  }
  const surfaces: [string | undefined, ApiCardSource][] = [
    [env.WORKOS_CONNECT_CLI_CLIENT_ID, "cli"],
    [env.WORKOS_CONNECT_RAYCAST_CLIENT_ID, "raycast"],
    [env.WORKOS_CONNECT_CHROME_CLIENT_ID, "extension"],
    [env.WORKOS_CONNECT_FIREFOX_CLIENT_ID, "extension"],
  ];
  return surfaces.find(([id]) => Boolean(id) && id === clientId)?.[1] ?? "api";
};
