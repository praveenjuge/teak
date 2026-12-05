import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/convex/shared/appApiContract";
import {
  matchPublicApiOperation,
  type PublicApiOperationId,
} from "@teak/convex/shared/publicApiContract";
import { buildPublicApiOpenApi } from "@teak/convex/shared/publicApiOpenApi/document";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import type { JWTPayload } from "jose";
import { isBootstrapFunction, serveBootstrap } from "../auth/bootstrap";
import { serveOAuthDisconnect } from "../auth/oauthDisconnect";
import { limitApiRequest, limitInvalidAuth } from "../auth/rateLimits";
import { authorizeV1, type V1Caller } from "../auth/v1Caller";
import type { WorkosSession } from "../auth/workosSession";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { shadowCallerOf } from "../shadow/caller";
import { vaultFor } from "../vault/userVault";
import { servesAnyWrites, servesWritesFor } from "../writeAccess";
import { servesAppWrite } from "../writes/app";
import { servesV1Write } from "../writes/v1/serve";
import { appAnswer, appApiHeaders, type ReadResponse } from "./appApi";
import type { SessionCaller } from "./context";
import { notServedBody } from "./serve";
import { resolveSessionOwner, sessionTeakUserId } from "./session";
import { gatewayHeaders, respond } from "./v1/envelope";

// The app API (`POST /app/<module>/<name>`) and `/v1` routes: every query
// and GET, and the card writes (src/writes), each answered by its port
// inside the caller's vault, as Convex answers it. Writes run only where
// `TEAK_API_SERVES_WRITES` is on (local stacks); elsewhere, and for every
// write not ported yet, they answer 501.
//
// `/v1` takes API keys, checked against D1, and WorkOS Connect tokens
// (src/auth/v1Caller.ts), and the shadow (src/shadow), which runs a read as
// the account the edge already authorized. The MCP server (src/mcp) runs its
// tool calls through `serveV1Operation`, as its caller.

interface ReadEnv {
  Bindings: Env;
  Variables: { claims: JWTPayload; session: WorkosSession };
}

/** A vault no user owns, for a session with no Teak user: every read is empty. */
const NO_USER_VAULT = "__no_user__";

const fromReadResponse = (response: ReadResponse) =>
  new Response(response.status === 204 ? null : response.body, {
    status: response.status,
    headers: response.headers as [string, string][],
  });

/** A JSON answer with the app API's headers. */
const appJson = (status: number, body: unknown) =>
  fromReadResponse(appAnswer(status, body));

/** A JSON answer with the public API gateway's headers. */
const v1Answer = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) => fromReadResponse(respond({ status, body, headers }));

/** The verified session and the Teak owner it resolves to, if any. */
const sessionCaller = async (
  env: Env,
  verified: WorkosSession | undefined,
  claims: JWTPayload
): Promise<SessionCaller | null> =>
  verified
    ? {
        ...verified,
        claims,
        owner: await resolveSessionOwner(
          drizzle(env.GLOBAL_DB, { schema: globalSchema }),
          verified.workosUserId,
          verified.emailVerified
        ),
      }
    : null;

export const readRoutes = () => {
  const routes = new Hono<ReadEnv>();

  // CORS preflights, answered as `appApi/http.ts` and `v1CorsPreflight` do.
  routes.options(
    "/app/*",
    () => new Response(null, { status: 204, headers: appApiHeaders() })
  );
  routes.options(
    "/v1/*",
    () => new Response(null, { status: 204, headers: gatewayHeaders() })
  );

  // The public API's OpenAPI document, the one Convex serves, listing this
  // origin as its development server.
  routes.get("/openapi.json", (c) =>
    v1Answer(200, buildPublicApiOpenApi(new URL(c.req.url).origin))
  );

  routes.post("/app/*", async (c) => {
    const fn = appApiFunctionFor(new URL(c.req.url).pathname);
    if (!fn) {
      return appJson(404, { code: "NOT_FOUND", error: "Not found" });
    }
    const kind = APP_API_FUNCTIONS[fn.name];
    const shadowCaller = shadowCallerOf(c.req.raw);
    // Sign-in's bootstrap may run for a WorkOS user with no Teak owner yet,
    // so it runs here, not in a vault.
    if (isBootstrapFunction(fn.name)) {
      // Where writes are on for some account; `serveBootstrap` decides
      // whether this one signs in here.
      if (shadowCaller || !(await servesAnyWrites(c.env))) {
        return appJson(501, notServedBody(fn.name));
      }
      const verified = c.get("session") as WorkosSession | undefined;
      return fromReadResponse(
        await serveBootstrap(
          c.env,
          fn.name,
          verified ? c.get("claims") : null,
          c.req.raw,
          await c.req.text()
        )
      );
    }
    if (
      kind !== "query" &&
      !(
        !shadowCaller &&
        servesAppWrite(fn.name) &&
        (await servesAnyWrites(c.env))
      )
    ) {
      return appJson(501, notServedBody(fn.name));
    }
    // Signed out (no token, or one that doesn't verify), a function runs as
    // no one, as Convex runs it for a caller it can't verify.
    const session = await sessionCaller(
      c.env,
      c.get("session") as WorkosSession | undefined,
      c.get("claims")
    );
    const teakUserId = sessionTeakUserId(session);
    if (shadowCaller && teakUserId !== shadowCaller) {
      return appJson(401, {
        code: "UNAUTHENTICATED",
        error: "The session isn't the shadowed account's",
      });
    }
    if (kind !== "query" && !(await servesWritesFor(c.env, teakUserId))) {
      return appJson(501, notServedBody(fn.name));
    }
    const vault = vaultFor(c.env, teakUserId ?? NO_USER_VAULT);
    const body = await c.req.text();
    if (kind !== "query") {
      return fromReadResponse(
        await vault.serveWrite({
          kind: "app",
          name: fn.name,
          body,
          requestUrl: c.req.url,
          session,
          teakUserId,
        })
      );
    }
    return fromReadResponse(
      await vault.serveRead({
        kind: "app",
        name: fn.name,
        body,
        requestUrl: c.req.url,
        session,
        shadow: Boolean(shadowCaller),
      })
    );
  });

  routes.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/v1/*", async (c) => {
    const match = matchPublicApiOperation(
      c.req.method,
      new URL(c.req.url).pathname
    );
    if (!match) {
      return v1Answer(404, { code: "NOT_FOUND", error: "No such route" });
    }
    const shadowCaller = shadowCallerOf(c.req.raw);
    // A Connect grant's disconnect answers with no body and needs no live
    // token, so it runs outside the `/v1` operations.
    if (match.operationId === "disconnectOAuthConsent" && !shadowCaller) {
      return await serveOAuthDisconnect(c.env, c.req.raw);
    }
    const call: V1OperationCall = {
      body: c.req.method === "GET" ? "" : await c.req.text(),
      idempotencyKey: c.req.header("Idempotency-Key") ?? null,
      method: c.req.method,
      operationId: match.operationId,
      params: { ...match.params },
      shadow: Boolean(shadowCaller),
      url: c.req.url,
    };
    if (!(await servesV1Operation(c.env, call))) {
      return v1Answer(501, notServedBody(match.operationId));
    }
    let caller: V1Caller | null = shadowCaller
      ? // A shadow call is never charged: Convex charged the real one.
        {
          cardSource: "api",
          rateLimitKey: `shadow:${shadowCaller}`,
          teakUserId: shadowCaller,
        }
      : null;
    if (!caller) {
      const resolved = await authorizeV1(c.env, c.req.raw);
      if (!("teakUserId" in resolved)) {
        // A credential that didn't check out spends the shared limit.
        const limited =
          resolved.status === 401
            ? await limitInvalidAuth(c.env, c.req.raw)
            : null;
        const answer = limited ?? resolved;
        return v1Answer(answer.status, answer.body, answer.headers);
      }
      const limited = await limitApiRequest(c.env, c.req.raw, resolved);
      if (limited) {
        return v1Answer(limited.status, limited.body, limited.headers);
      }
      caller = resolved;
    }
    return await serveV1Operation(c.env, caller, call);
  });

  return routes;
};

/** One `/v1` operation, as a route or an MCP tool call asks for it. */
export interface V1OperationCall {
  /** The request's JSON body, `""` for a GET. */
  body: string;
  idempotencyKey: string | null;
  method: string;
  operationId: PublicApiOperationId;
  params: Record<string, string>;
  shadow: boolean;
  url: string;
}

/**
 * Whether teak-api answers the operation here: every read, and a write it
 * has ported where writes are on, for the caller's account once it is known
 * (never for a shadow call).
 */
export const servesV1Operation = async (
  env: Env,
  call: V1OperationCall,
  teakUserId?: string
): Promise<boolean> =>
  call.method === "GET" ||
  (!call.shadow &&
    servesV1Write(call.operationId) &&
    (teakUserId === undefined
      ? await servesAnyWrites(env)
      : await servesWritesFor(env, teakUserId)));

/**
 * Runs one `/v1` operation for a caller already authorized, in its vault:
 * the `/v1` routes' and the MCP server's tool calls' (src/mcp) way in.
 */
export const serveV1Operation = async (
  env: Env,
  caller: V1Caller,
  call: V1OperationCall
): Promise<Response> => {
  if (!(await servesV1Operation(env, call, caller.teakUserId))) {
    return v1Answer(501, notServedBody(call.operationId));
  }
  const vault = vaultFor(env, caller.teakUserId);
  if (call.method !== "GET") {
    return fromReadResponse(
      await vault.serveWrite({
        kind: "v1",
        body: call.body,
        cardSource: caller.cardSource,
        idempotencyKey: call.idempotencyKey,
        operationId: call.operationId,
        params: call.params,
        teakUserId: caller.teakUserId,
        url: call.url,
      })
    );
  }
  return fromReadResponse(
    await vault.serveRead({
      kind: "v1",
      operationId: call.operationId,
      params: call.params,
      shadow: call.shadow,
      teakUserId: caller.teakUserId,
      url: call.url,
    })
  );
};
