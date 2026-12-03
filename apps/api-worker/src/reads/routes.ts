import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/convex/shared/appApiContract";
import { matchPublicApiOperation } from "@teak/convex/shared/publicApiContract";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import type { JWTPayload } from "jose";
import type { WorkosSession } from "../auth/workosSession";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { shadowCallerOf } from "../shadow/caller";
import { vaultFor } from "../vault/userVault";
import type { ReadResponse } from "./appApi";
import type { SessionCaller } from "./context";
import type { ReadCall } from "./serve";
import { resolveSessionOwner, sessionTeakUserId } from "./session";

// The read routes: every app API query (`POST /app/<module>/<name>`) and
// every `/v1` GET, each answered by its port (src/reads), inside the
// caller's vault, as Convex answers it. Writes aren't served yet and
// answer 501.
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

const fromReadResponse = (response: ReadResponse) =>
  new Response(response.body, {
    status: response.status,
    headers: response.headers as [string, string][],
  });

/** Runs a read in a user's vault. */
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
    // Signed out (no token, or one that doesn't verify), a read runs as no
    // one, as Convex runs it for a caller it can't verify.
    const verified = c.get("session") as WorkosSession | undefined;
    const session: SessionCaller | null = verified
      ? {
          ...verified,
          claims: c.get("claims"),
          owner: await resolveSessionOwner(
            drizzle(c.env.GLOBAL_DB, { schema: globalSchema }),
            verified.workosUserId,
            verified.emailVerified
          ),
        }
      : null;
    const teakUserId = sessionTeakUserId(session);
    const shadowCaller = shadowCallerOf(c.req.raw);
    if (shadowCaller && teakUserId !== shadowCaller) {
      return c.json(
        {
          code: "UNAUTHENTICATED",
          error: "The session isn't the shadowed account's",
        },
        401
      );
    }
    return await inVault(c.env, teakUserId ?? NO_USER_VAULT, {
      kind: "app",
      name: fn.name,
      body: await c.req.text(),
      requestUrl: c.req.url,
      session,
      shadow: Boolean(shadowCaller),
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
    const teakUserId = shadowCallerOf(c.req.raw);
    if (!teakUserId) {
      return c.json(
        {
          code: "UNAUTHENTICATED",
          error: "teak-api takes API keys and OAuth tokens from phase 12",
        },
        401
      );
    }
    return await inVault(c.env, teakUserId, {
      kind: "v1",
      operationId: match.operationId,
      params: { ...match.params },
      shadow: true,
      teakUserId,
      url: c.req.url,
    });
  });

  return routes;
};
