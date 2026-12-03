import { bearerCredentialKind, parseBearer } from "@teak/convex/shared/bearer";
import { sha256Hex } from "@teak/files-protocol";
import { decodeJwt } from "jose";
import { copySourceConfig, runAccountCopy } from "../copy/run";
import type { Env } from "../env";

// Who a `/v1` request is for, until teak-api checks API keys and OAuth tokens
// itself (phase 12, with the key hashes in D1). Where writes are on (local
// stacks only, `TEAK_API_SERVES_WRITES`), teak-api asks the Convex
// deployment it shadows: `GET /v1/me` with the caller's own bearer answers
// the Teak user it belongs to, after every check Convex makes (revoked keys,
// deleted accounts, its rate limits). A refusal is passed on as Convex
// answered it. An answer is kept a minute per credential, as the edge keeps
// its identity lookups.
//
// An account teak-api meets for the first time (no D1 `users` row, so its
// vault is still empty) is copied from that Convex deployment first, as an
// account's move will copy it, so its vault starts where Convex is.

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
const copyFirstVisit = (env: Env, teakUserId: string): Promise<void> => {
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
