import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/convex/shared/appApiContract";
import { matchPublicApiOperation } from "@teak/convex/shared/publicApiContract";
import type { UserIdentity } from "convex/server";
import { Hono } from "hono";
import type { JWTPayload } from "jose";
import type { WorkosSession } from "../auth/workosSession";
import type { Env } from "../env";
import { vaultFor } from "../vault/userVault";
import { fromReadResponse, type ReadCall, toReadRequest } from "./serve";

// The read routes: every app API query (`POST /app/<module>/<name>`) and
// every `/v1` GET, answered by the Convex function or handler Convex runs
// for them, inside the caller's vault (src/reads/serve.ts). Writes aren't
// served yet and answer 501.
//
// `/v1` takes no credential of its own yet: API keys and OAuth tokens move
// with the API keys port (phase 12). Until then it answers only the shadow
// (src/shadow), which runs a read as the account the edge already
// authorized.

interface ReadEnv {
  Bindings: Env;
  Variables: { claims: JWTPayload; session: WorkosSession };
}

const notServed = (what: string) =>
  Response.json(
    { code: "NOT_SERVED", error: `teak-api doesn't serve ${what} yet` },
    { status: 501 }
  );

/** A vault no user owns, for a session with no Teak user: every read is empty. */
const NO_USER_VAULT = "__no_user__";

/** The Teak user a WorkOS user signs in as, from D1 `users`. */
export const teakUserFor = async (
  db: D1Database,
  workosUserId: string
): Promise<string | null> => {
  const row = await db
    .prepare(
      "SELECT teak_user_id FROM users WHERE workos_user_id = ? ORDER BY deleted_at IS NOT NULL, creation_time LIMIT 1"
    )
    .bind(workosUserId)
    .first<{ teak_user_id: string }>();
  return row?.teak_user_id ?? null;
};

/**
 * The caller as Convex's `ctx.auth.getUserIdentity()` gives it for an
 * AuthKit token: the token's claims as they are (Convex passes a custom
 * JWT's claims through raw), with Convex's own `issuer`, `subject` and
 * `tokenIdentifier`.
 */
export const identityFromClaims = (claims: JWTPayload): UserIdentity => {
  const { iss, sub, ...rest } = claims;
  return {
    ...rest,
    issuer: String(iss),
    subject: String(sub),
    tokenIdentifier: `${iss}|${sub}`,
  } as UserIdentity;
};

/** Runs a read in its user's vault. */
const inVault = async (env: Env, vaultName: string, call: ReadCall) =>
  fromReadResponse(await vaultFor(env, vaultName).serveRead(call));

export const readRoutes = () => {
  const routes = new Hono<ReadEnv>();

  routes.post("/app/*", async (c) => {
    const fn = appApiFunctionFor(new URL(c.req.url).pathname);
    if (!fn) {
      return c.json({ code: "NOT_FOUND", error: "Not found" }, 404);
    }
    if (APP_API_FUNCTIONS[fn.name] !== "query") {
      return notServed(fn.name);
    }
    const session = c.get("session");
    const teakUserId = await teakUserFor(c.env.GLOBAL_DB, session.workosUserId);
    const shadowCaller = c.env.SHADOW_CALLER;
    if (shadowCaller && teakUserId !== shadowCaller) {
      return c.json(
        {
          code: "UNAUTHENTICATED",
          error: "The session isn't the shadowed account's",
        },
        401
      );
    }
    return inVault(c.env, teakUserId ?? NO_USER_VAULT, {
      kind: "app",
      identity: identityFromClaims(c.get("claims")),
      request: await toReadRequest(c.req.raw),
    });
  });

  routes.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/v1/*", async (c) => {
    const match = matchPublicApiOperation(
      c.req.method,
      new URL(c.req.url).pathname
    );
    if (!match) {
      return c.json({ code: "NOT_FOUND", error: "No such route" }, 404);
    }
    if (c.req.method !== "GET") {
      return notServed(match.operationId);
    }
    const teakUserId = c.env.SHADOW_CALLER;
    if (!teakUserId) {
      return c.json(
        {
          code: "UNAUTHENTICATED",
          error: "teak-api takes API keys and OAuth tokens from phase 12",
        },
        401
      );
    }
    return inVault(c.env, teakUserId, {
      kind: "v1",
      teakUserId,
      request: await toReadRequest(c.req.raw),
    });
  });

  return routes;
};
