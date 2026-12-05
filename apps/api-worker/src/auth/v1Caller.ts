import { bearerCredentialKind, parseBearer } from "@teak/convex/shared/bearer";
import type { WorkosResource } from "@teak/convex/shared/workosConnectTokens";
import { sha256Hex } from "@teak/files-protocol";
import { drizzle } from "drizzle-orm/d1";
import { copySourceConfig, runAccountCopy } from "../copy/run";
import type { Env } from "../env";
import {
  API_KEY_ACCESS,
  storedOwnerIsLive,
  validateKey,
} from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import { servesWritesFor } from "../writeAccess";
import { checkConnectToken } from "./connect";

// Who a `/v1` or `/mcp` request is for (`publicApi/http/auth.ts`). An API
// key is checked against the hashes in D1 `api_keys` (src/global/apiKeys.ts):
// a key that is live, a live secret key with full access, of an owner who is
// live. A WorkOS Connect (OAuth) token is checked for the resource it was
// asked for, `api` or `mcp` (src/auth/connect.ts). For a key D1 doesn't hold
// yet, a teak-api that takes writes (local stacks only,
// `TEAK_API_SERVES_WRITES`) asks the Convex deployment it shadows: `GET
// /v1/me` with the caller's own bearer answers the Teak user it belongs to,
// and a refusal is passed on as Convex answered it. That answer is kept a
// minute per credential, as the edge keeps its identity lookups.
//
// An account teak-api meets for the first time that way (no D1 `users` row,
// so its vault is still empty) is copied from that Convex deployment first,
// as an account's move will copy it, so its vault starts where Convex is,
// its key hashes included. The per-owner and invalid-credential rate limits
// are charged by the caller.

/** The client behind a public API call: `cardSourceForCaller`. */
export type ApiCardSource = "api" | "mcp" | "cli" | "raycast" | "extension";

export interface V1Caller {
  cardSource: ApiCardSource;
  /**
   * The `publicApiRequests` key the call is charged to, as Convex keys it:
   * `component:<keyId>` for an API key, `workos:<clientId>:<teakUserId>`
   * (`workosRateLimitKey`) for a Connect token. A key Convex vouched for
   * (`resolveV1Caller`) has no key ID here, so it is keyed by its hash.
   */
  rateLimitKey: string;
  teakUserId: string;
}

export interface V1Refusal {
  body: unknown;
  headers: Record<string, string>;
  status: number;
}

const CACHE_MS = 60_000;
const cache = new Map<string, { caller: V1Caller; until: number }>();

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
): Promise<{ keyId?: string; known: boolean; teakUserId: string | null }> => {
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  const key = await validateKey(db, token, Date.now());
  if (!key) {
    return { known: key === false, teakUserId: null };
  }
  const usable =
    key.type === "secret" &&
    key.env === "live" &&
    key.scopes.includes(API_KEY_ACCESS) &&
    (await storedOwnerIsLive(db, key.ownerId));
  return {
    keyId: key.keyId,
    known: true,
    teakUserId: usable ? key.ownerId : null,
  };
};

/**
 * The caller of `request` for `resource` (`withAuthorizedUser`), or its
 * refusal: an API key from D1, else (where `takesV1CredentialsViaConvex`)
 * what Convex says; a Connect token, checked here.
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
      {
        // An account on teak-api keeps its consents here, as Settings lists
        // and disconnects them from D1.
        record: (teakUserId) => servesWritesFor(env, teakUserId),
        resource,
      }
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
  if (owner.known || !takesV1CredentialsViaConvex(env)) {
    return INVALID_API_KEY();
  }
  return await resolveV1Caller(env, request, resource);
};

/** Whether this teak-api takes `/v1` credentials through Convex. */
export const takesV1CredentialsViaConvex = (env: Env) =>
  env.TEAK_API_SERVES_WRITES === "true" && Boolean(env.CONVEX_SITE_URL);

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

/** The `/v1` caller of `request`, or Convex's refusal. */
export const resolveV1Caller = async (
  env: Env,
  request: Request,
  resource: WorkosResource = "api",
  fetcher: typeof fetch = fetch
): Promise<V1Caller | V1Refusal> => {
  const authorization = request.headers.get("Authorization") ?? "";
  const hash = await sha256Hex(authorization);
  const key = `${resource}:${hash}`;
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) {
    return cached.caller;
  }
  const response = await fetcher(
    `${new URL(env.CONVEX_SITE_URL as string).origin}/v1/me`,
    { headers: authorization ? { Authorization: authorization } : {} }
  );
  const body: unknown = await response.json().catch(() => null);
  // `/v1/me` answers `{ data: { id, ... } }`.
  const id = (body as { data?: { id?: unknown } } | null)?.data?.id;
  if (response.ok && typeof id === "string") {
    const caller: V1Caller = {
      cardSource: cardSourceFor(env, undefined, resource),
      rateLimitKey: `convex:${hash}`,
      teakUserId: id,
    };
    await copyFirstVisit(env, id);
    cache.set(key, { caller, until: Date.now() + CACHE_MS });
    return caller;
  }
  const headers: Record<string, string> = {};
  for (const name of ["Retry-After", "RateLimit-Reset", "WWW-Authenticate"]) {
    const value = response.headers.get(name);
    if (value) {
      headers[name] = value;
    }
  }
  return {
    status: response.ok ? 502 : response.status,
    body: response.ok
      ? { code: "INTERNAL_ERROR", error: "The caller couldn't be checked" }
      : body,
    headers,
  };
};

const copies = new Map<string, Promise<void>>();

/** Copies an account teak-api has never seen, once. */
export const copyFirstVisit = (env: Env, teakUserId: string): Promise<void> => {
  let copy = copies.get(teakUserId);
  if (!copy) {
    copy = (async () => {
      const source = copySourceConfig(env);
      const known = await env.GLOBAL_DB.prepare(
        "SELECT 1 FROM users WHERE teak_user_id = ? LIMIT 1"
      )
        .bind(teakUserId)
        .first();
      if (known || !source) {
        return;
      }
      const report = await runAccountCopy(env, source, teakUserId);
      console.log("[v1Caller] copied a new account", {
        teakUserId,
        ok: report.ok,
      });
      if (!report.ok) {
        // The next request tries the copy again.
        copies.delete(teakUserId);
      }
    })().catch((error) => {
      copies.delete(teakUserId);
      throw error;
    });
    copies.set(teakUserId, copy);
  }
  return copy;
};

/** Forgets cached callers (tests). */
export const clearV1Callers = () => {
  cache.clear();
  copies.clear();
};
