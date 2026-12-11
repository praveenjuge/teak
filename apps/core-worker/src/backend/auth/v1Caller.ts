import type { CardChangeSource } from "@teak/shared/analytics";
import { bearerCredentialKind, parseBearer } from "@teak/shared/bearer";
import {
  TEAK_CLIENT_HEADER,
  TEAK_CLIENT_SOURCES,
  type TeakClientSource,
} from "@teak/shared/publicApiHeaders";
import { Effect } from "effect";
import type { JWTVerifyGetKey } from "jose";
import { GlobalDatabase, runThrowingCause } from "../../services";
import { log } from "../../services/logging";
import type { Env } from "../env";
import {
  API_KEY_ACCESS,
  storedOwnerIsLive,
  type ValidatedKey,
  validateKey,
} from "../global/apiKeys";
import type { GlobalDb, SessionCaller } from "../reads/context";
import { resolveSessionOwner } from "../reads/session";
import { claimsSessionIssuer } from "../workos/workosApi";
import { checkConnectToken } from "./connect";
import type { WorkosResource } from "./workosConnectTokens";
import { verifyWorkosSessionClaims } from "./workosSession";

// Who a `/v1` or `/mcp` request is for (`publicApi/http/auth.ts`). An API
// key is checked against the hashes in D1 `api_keys` (src/global/apiKeys.ts):
// a key that is live, a live secret key with full access, of an owner who is
// live. A WorkOS Connect (OAuth) token is checked for the resource it was
// asked for, `api` or `mcp` (src/auth/connect.ts). A Teak app's AuthKit
// session token (src/auth/workosSession.ts) works on `api` too: it is the
// one credential the session-only operations take. The per-owner and
// invalid-credential rate limits are charged by the caller. The edge proxy
// runs this once per request and hands the answer on (`EdgeHandoff`).

/** The client behind a public API call: `cardSourceForCaller`. */
export type ApiCardSource =
  | "api"
  | "mcp"
  | "cli"
  | "raycast"
  | "extension"
  | TeakClientSource;

/** Whether a caller is one of Teak's own apps, signed in with a session. */
export const isTeakApp = (source: ApiCardSource): source is TeakClientSource =>
  (TEAK_CLIENT_SOURCES as readonly string[]).includes(source);

/** How card-change analytics names a caller: the Teak apps are all `app`. */
export const changeSourceFor = (source: ApiCardSource): CardChangeSource =>
  isTeakApp(source) ? "app" : (source as CardChangeSource);

export interface V1Caller {
  cardSource: ApiCardSource;
  /**
   * The `publicApiRequests` key the call is charged to:
   * `component:<keyId>` for an API key, `workos:<clientId>:<teakUserId>`
   * (`workosRateLimitKey`) for a Connect token.
   */
  rateLimitKey: string;
  /** A Teak app's signed-in person; null for an API key or Connect token. */
  session: SessionCaller | null;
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

/** A key `/v1` accepts: a live secret key with full access, of a live owner. */
const keyIsUsable = async (
  db: GlobalDb,
  key: Pick<ValidatedKey, "env" | "ownerId" | "scopes" | "type">
): Promise<boolean> =>
  key.type === "secret" &&
  key.env === "live" &&
  key.scopes.includes(API_KEY_ACCESS) &&
  (await storedOwnerIsLive(db, key.ownerId));

/**
 * `validateComponentApiKey`: the owner of a live API key, or null for a key
 * D1 doesn't hold or won't accept.
 */
const keyOwner = (
  env: Env,
  token: string
): Promise<{ keyId?: string; teakUserId: string | null }> =>
  runThrowingCause(
    GlobalDatabase.layer(env.GLOBAL_DB),
    GlobalDatabase.use((global) =>
      Effect.gen(function* () {
        const key = yield* global.query((db) =>
          validateKey(db, token, Date.now())
        );
        if (!key) {
          return { teakUserId: null };
        }
        const usable = yield* global.query((db) => keyIsUsable(db, key));
        return { keyId: key.keyId, teakUserId: usable ? key.ownerId : null };
      })
    )
  );

/** The app a session call names, or `web`. */
const clientSource = (request: Request): TeakClientSource => {
  const named = request.headers.get(TEAK_CLIENT_HEADER)?.trim().toLowerCase();
  return (
    TEAK_CLIENT_SOURCES.find((source) => source === named) ?? ("web" as const)
  );
};

/**
 * A Teak app's signed-in caller, or its refusal: the session token checks
 * out and its WorkOS user maps to a live Teak account. WorkOS keys that
 * can't be read answer 503: not the caller's fault.
 */
const authorizeSession = async (
  env: Env,
  request: Request,
  token: string,
  keySet: JWTVerifyGetKey
): Promise<V1Caller | V1Refusal> => {
  let verified: Awaited<ReturnType<typeof verifyWorkosSessionClaims>>;
  try {
    verified = await verifyWorkosSessionClaims(token, {
      clientId: env.WORKOS_CLIENT_ID,
      keySet,
    });
  } catch (error) {
    log.error("[auth] AuthKit keys unavailable", error);
    return refusal(
      503,
      "SERVICE_UNAVAILABLE",
      "Sign-in can't be checked right now"
    );
  }
  if (!verified) {
    return refusal(401, "UNAUTHORIZED", "Invalid or expired access token");
  }
  const { emailVerified, workosUserId } = verified.session;
  const owner = await runThrowingCause(
    GlobalDatabase.layer(env.GLOBAL_DB),
    GlobalDatabase.use((global) =>
      global.query((db) => resolveSessionOwner(db, workosUserId, emailVerified))
    )
  );
  const session: SessionCaller = {
    ...verified.session,
    claims: verified.claims,
    owner,
  };
  if (owner.status !== "ok") {
    return {
      status: 403,
      body: {
        code: "ACCOUNT_UNAVAILABLE",
        error: "This sign-in has no Teak account it can use",
        reason: owner.reason,
      },
      headers: {},
    };
  }
  return {
    cardSource: clientSource(request),
    rateLimitKey: `session:${owner.teakUserId}`,
    session,
    teakUserId: owner.teakUserId,
  };
};

export interface AuthorizeOptions {
  /** AuthKit's signing keys, for session tokens; tests pass their own. */
  keySet?: JWTVerifyGetKey;
}

/**
 * The caller of `request` for `resource` (`withAuthorizedUser`), or its
 * refusal: an API key from D1, a Connect token, or on `api` a Teak app's
 * AuthKit session token.
 */
export const authorizeV1 = async (
  env: Env,
  request: Request,
  resource: WorkosResource = "api",
  { keySet }: AuthorizeOptions = {}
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
  if (
    kind === "workos_connect" &&
    resource === "api" &&
    keySet &&
    claimsSessionIssuer(token, env.WORKOS_CLIENT_ID)
  ) {
    return await authorizeSession(env, request, token, keySet);
  }
  if (kind === "workos_connect") {
    const checked = await runThrowingCause(
      GlobalDatabase.layer(env.GLOBAL_DB),
      GlobalDatabase.use((global) =>
        global.query((db) => checkConnectToken(env, db, token, { resource }))
      )
    );
    if (checked.status === "ok") {
      return {
        cardSource: cardSourceFor(env, checked.clientId, resource),
        rateLimitKey: `workos:${checked.clientId}:${checked.teakUserId}`,
        session: null,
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
      session: null,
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
