import { bearerCredentialKind, parseBearer } from "@teak/convex/shared/bearer";
import { sha256Hex } from "@teak/files-protocol";
import { drizzle } from "drizzle-orm/d1";
import { decodeJwt } from "jose";
import { copySourceConfig, runAccountCopy } from "../copy/run";
import type { Env } from "../env";
import {
  API_KEY_ACCESS,
  storedOwnerIsLive,
  validateKey,
} from "../global/apiKeys";
import * as globalSchema from "../global/schema";

// Who a `/v1` request is for. An API key is checked here, against the hashes
// in D1 `api_keys` (src/global/apiKeys.ts), as `publicApi/http/auth.ts`
// checks one: a key that is live, a live secret key with full access, of an
// owner who is live. WorkOS Connect (OAuth) tokens are checked here from
// phase 13, with OAuth discovery and the MCP server; until then, and for a
// key D1 doesn't hold yet, a teak-api that takes writes (local stacks only,
// `TEAK_API_SERVES_WRITES`) asks the Convex deployment it shadows: `GET
// /v1/me` with the caller's own bearer answers the Teak user it belongs to,
// and a refusal is passed on as Convex answered it. An answer is kept a
// minute per credential, as the edge keeps its identity lookups.
//
// An account teak-api meets for the first time that way (no D1 `users` row,
// so its vault is still empty) is copied from that Convex deployment first,
// as an account's move will copy it, so its vault starts where Convex is,
// its key hashes included. The per-owner and invalid-credential rate limits
// move to teak-api in phase 13.

/** The client behind a public API call: `cardSourceForCaller`. */
export type ApiCardSource = "api" | "mcp" | "cli" | "raycast" | "extension";

export interface V1Caller {
  cardSource: ApiCardSource;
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
): Promise<{ known: boolean; teakUserId: string | null }> => {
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
  return { known: true, teakUserId: usable ? key.ownerId : null };
};

/**
 * The `/v1` caller of `request`, or its refusal: an API key from D1, else
 * (where `takesV1CredentialsViaConvex`) what Convex says.
 */
export const authorizeV1 = async (
  env: Env,
  request: Request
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
  if (kind === "api_key") {
    const owner = await keyOwner(env, token);
    if (owner.teakUserId) {
      return { cardSource: "api", teakUserId: owner.teakUserId };
    }
    if (owner.known || !takesV1CredentialsViaConvex(env)) {
      return INVALID_API_KEY();
    }
  } else if (!takesV1CredentialsViaConvex(env)) {
    return refusal(
      401,
      "UNAUTHORIZED",
      "teak-api takes WorkOS Connect tokens from phase 13"
    );
  }
  return await resolveV1Caller(env, request);
};

/** Whether this teak-api takes `/v1` credentials through Convex. */
export const takesV1CredentialsViaConvex = (env: Env) =>
  env.TEAK_API_SERVES_WRITES === "true" && Boolean(env.CONVEX_SITE_URL);

/** `cardSourceForCaller`: Teak's own OAuth clients by client ID, else `api`. */
const cardSourceFor = (env: Env, token: string | null): ApiCardSource => {
  if (bearerCredentialKind(token) !== "workos_connect" || !token) {
    return "api";
  }
  let clientId: unknown;
  try {
    clientId = decodeJwt(token).client_id;
  } catch {
    return "api";
  }
  const surfaces: [string | undefined, ApiCardSource][] = [
    [env.WORKOS_CONNECT_CLI_CLIENT_ID, "cli"],
    [env.WORKOS_CONNECT_RAYCAST_CLIENT_ID, "raycast"],
    [env.WORKOS_CONNECT_CHROME_CLIENT_ID, "extension"],
    [env.WORKOS_CONNECT_FIREFOX_CLIENT_ID, "extension"],
  ];
  return (
    surfaces.find(([id]) => id !== undefined && id === clientId)?.[1] ?? "api"
  );
};

/** The `/v1` caller of `request`, or Convex's refusal. */
export const resolveV1Caller = async (
  env: Env,
  request: Request,
  fetcher: typeof fetch = fetch
): Promise<V1Caller | V1Refusal> => {
  const authorization = request.headers.get("Authorization") ?? "";
  const key = await sha256Hex(authorization);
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
      cardSource: cardSourceFor(env, parseBearer(authorization)),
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
