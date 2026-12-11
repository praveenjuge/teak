import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/shared/appApiContract";
import {
  matchPublicApiOperation,
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
  type PublicApiOperationSpec,
} from "@teak/shared/publicApiContract";
import { buildPublicApiOpenApi } from "@teak/shared/publicApiOpenApi/document";
import { BootstrapAccountRequest } from "@teak/shared/publicApiSchemas/account";
import { Data, Effect } from "effect";
import { Hono } from "hono";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { fromPromise } from "../../boundary/entry";
import { handle } from "../../boundary/route";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { errorMessage } from "../../errors";
import {
  GlobalDatabase,
  runThrowingCause,
  type VaultCallFailed,
  Vaults,
} from "../../services";
import { authConfig } from "../account/reads";
import {
  isBootstrapFunction,
  runBootstrap,
  serveBootstrap,
} from "../auth/bootstrap";
import { edgeHandoffFor, handedOffCaller } from "../auth/edgeHandoff";
import { serveOAuthDisconnect } from "../auth/oauthDisconnect";
import { limitApiRequest, limitInvalidAuth } from "../auth/rateLimits";
import { authorizeV1, type V1Caller } from "../auth/v1Caller";
import {
  bearerToken,
  checkSessionToken,
  type WorkosSession,
} from "../auth/workosSession";
import type { Env } from "../env";
import { servesAppWrite } from "../writes/app";
import { servesV1Write } from "../writes/v1/serve";
import { appAnswer, appApiHeaders, type ReadResponse } from "./appApi";
import type { SessionCaller } from "./context";
import { notServedBody } from "./serve";
import { resolveSessionOwner, sessionTeakUserId } from "./session";
import { invalidInput } from "./v1/appBacked";
import { gatewayHeaders, respond } from "./v1/envelope";

// The app API (`POST /app/<module>/<name>`) and `/v1` routes: every query
// and GET, and the card writes (src/backend/writes), each answered by its port
// inside the caller's vault. A function the backend doesn't serve answers 501.
//
// `/v1` takes API keys, checked against D1, WorkOS Connect tokens and the
// Teak apps' AuthKit session tokens (src/auth/v1Caller.ts). The MCP server
// (src/mcp) runs its tool calls through `serveV1Operation`, as its caller.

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
const sessionCaller = (
  verified: WorkosSession | undefined,
  claims: JWTPayload
) =>
  verified
    ? GlobalDatabase.use((global) =>
        global.query((db) =>
          resolveSessionOwner(db, verified.workosUserId, verified.emailVerified)
        )
      ).pipe(
        Effect.map((owner): SessionCaller => ({ ...verified, claims, owner }))
      )
    : Effect.succeed(null);

export const readRoutes = (keySet: (env: Env) => JWTVerifyGetKey) => {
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

  // The public API's OpenAPI document, listing this origin as its
  // development server. Through the edge (Teak's own API) it
  // lists the public servers alone.
  routes.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    const spec = buildPublicApiOpenApi(origin);
    return v1Answer(
      200,
      origin === IN_WORKER_BACKEND_ORIGIN
        ? { ...spec, servers: spec.servers.slice(0, 2) }
        : spec
    );
  });

  routes.post(
    "/app/*",
    handle<ReadEnv>((c) =>
      Effect.gen(function* () {
        const fn = appApiFunctionFor(new URL(c.req.url).pathname);
        if (!fn) {
          return appJson(404, { code: "NOT_FOUND", error: "Not found" });
        }
        const kind = APP_API_FUNCTIONS[fn.name];
        // Sign-in's bootstrap may run for a WorkOS user with no Teak owner
        // yet, so it runs here, not in a vault.
        const { name } = fn;
        if (isBootstrapFunction(name)) {
          const verified = c.get("session") as WorkosSession | undefined;
          const body = yield* fromPromise(() => c.req.text());
          return fromReadResponse(
            yield* fromPromise(() =>
              serveBootstrap(
                c.env,
                name,
                verified ? c.get("claims") : null,
                body
              )
            )
          );
        }
        if (kind !== "query" && !servesAppWrite(fn.name)) {
          return appJson(501, notServedBody(fn.name));
        }
        // Signed out (no token, or one that doesn't verify), a function
        // runs as no one.
        const session = yield* sessionCaller(
          c.get("session") as WorkosSession | undefined,
          c.get("claims")
        );
        const teakUserId = sessionTeakUserId(session);
        const body = yield* fromPromise(() => c.req.text());
        const answer = yield* Vaults.use((vaults) =>
          vaults.call(teakUserId ?? NO_USER_VAULT, (vault) =>
            kind === "query"
              ? vault.serveRead({
                  kind: "app",
                  name: fn.name,
                  body,
                  requestUrl: c.req.url,
                  session,
                })
              : vault.serveWrite({
                  kind: "app",
                  name: fn.name,
                  body,
                  requestUrl: c.req.url,
                  session,
                  teakUserId,
                })
          )
        );
        return fromReadResponse(answer);
      })
    )
  );

  routes.on(
    ["GET", "POST", "PUT", "PATCH", "DELETE"],
    "/v1/*",
    handle<ReadEnv>((c) =>
      Effect.gen(function* () {
        const match = matchPublicApiOperation(
          c.req.method,
          new URL(c.req.url).pathname
        );
        if (!match) {
          return v1Answer(404, { code: "NOT_FOUND", error: "No such route" });
        }
        // A Connect grant's disconnect answers with no body and needs no
        // live token, so it runs outside the `/v1` operations.
        if (match.operationId === "disconnectOAuthConsent") {
          return yield* fromPromise(() =>
            serveOAuthDisconnect(c.env, c.req.raw)
          );
        }
        // Sign-in's settings need no credential and no vault.
        if (match.operationId === "getAuthConfig") {
          return v1Answer(200, authConfig({ env: c.env }));
        }
        // A new sign-in has no account, so no vault, until this links one.
        if (match.operationId === "bootstrapAccount") {
          return yield* v1Bootstrap(c.env, c.req.raw, keySet(c.env));
        }
        const call: V1OperationCall = {
          body:
            c.req.method === "GET"
              ? ""
              : yield* fromPromise(() => c.req.text()),
          idempotencyKey: c.req.header("Idempotency-Key") ?? null,
          method: c.req.method,
          operationId: match.operationId,
          params: { ...match.params },
          url: c.req.url,
        };
        if (!servesV1Operation(call)) {
          return v1Answer(501, notServedBody(match.operationId));
        }
        // The edge proxy checked the credential already, unless it was a
        // Teak app's session (or the request didn't come through it).
        const handoff = edgeHandoffFor(c.req.raw);
        const caller =
          handedOffCaller(handoff, "api") ??
          (yield* fromPromise(() =>
            authorizeV1(c.env, c.req.raw, "api", { keySet: keySet(c.env) })
          ));
        if (!("teakUserId" in caller)) {
          // A credential that didn't check out spends the shared limit.
          const limited =
            caller.status === 401
              ? yield* fromPromise(() => limitInvalidAuth(c.env, handoff))
              : null;
          const refusal = limited ?? caller;
          return v1Answer(refusal.status, refusal.body, refusal.headers);
        }
        // A Teak app's own calls are limited as the app API's are, by the
        // vault's write limits; the per-credential request limit is for
        // keys and Connect clients.
        if (!caller.session) {
          const limited = yield* fromPromise(() =>
            limitApiRequest(c.env, caller)
          );
          if (limited) {
            return v1Answer(limited.status, limited.body, limited.headers);
          }
        }
        return yield* v1Operation(caller, call);
      })
    )
  );

  return routes;
};

/** The body isn't JSON. */
class InvalidJsonBody extends Data.TaggedError("InvalidJsonBody") {}

/** `bootstrapAccount`: the session checks out, with or without an account. */
const v1Bootstrap = (env: Env, request: Request, keys: JWTVerifyGetKey) =>
  Effect.gen(function* () {
    const token = bearerToken(
      request.headers.get("Authorization") ?? undefined
    );
    const verified = token
      ? yield* checkSessionToken(token, {
          clientId: env.WORKOS_CLIENT_ID,
          keySet: keys,
        })
      : null;
    if (!verified) {
      return v1Answer(401, {
        code: "UNAUTHORIZED",
        error: "Sign in to a Teak app to do this",
      });
    }
    const text = yield* fromPromise(() => request.text());
    const body: unknown = text.trim()
      ? yield* Effect.try({
          try: () => JSON.parse(text) as unknown,
          catch: () => new InvalidJsonBody(),
        })
      : {};
    const args = BootstrapAccountRequest.safeParse(body);
    if (!args.success) {
      const refusal = invalidInput(args.error);
      return v1Answer(refusal.status, {
        code: refusal.code,
        error: refusal.message,
      });
    }
    const result = yield* Effect.tryPromise({
      try: () => runBootstrap(env, verified.claims, args.data),
      catch: (cause) => new BootstrapFailed({ cause }),
    });
    return v1Answer(200, result);
  }).pipe(
    Effect.catchTags({
      InvalidJsonBody: () =>
        Effect.succeed(
          v1Answer(400, { code: "BAD_REQUEST", error: "Invalid JSON body" })
        ),
      SessionCheckUnavailable: ({ cause }) =>
        Effect.logError("[auth] AuthKit keys unavailable", cause).pipe(
          Effect.as(
            v1Answer(503, {
              code: "SERVICE_UNAVAILABLE",
              error: "Sign-in can't be checked right now",
            })
          )
        ),
      BootstrapFailed: ({ cause }) =>
        Effect.logError("[auth] bootstrap failed").pipe(
          Effect.annotateLogs({ error: errorMessage(cause) }),
          Effect.as(
            v1Answer(500, {
              code: "INTERNAL_ERROR",
              error: "The account couldn't be set up",
            })
          )
        ),
    })
  );

/** Setting up the account failed. */
class BootstrapFailed extends Data.TaggedError("BootstrapFailed")<{
  cause: unknown;
}> {}

/** One `/v1` operation, as a route or an MCP tool call asks for it. */
export interface V1OperationCall {
  /** The request's JSON body, `""` for a GET. */
  body: string;
  idempotencyKey: string | null;
  method: string;
  operationId: PublicApiOperationId;
  params: Record<string, string>;
  url: string;
}

/** Whether the backend answers the operation: every read, and the writes it has ported. */
export const servesV1Operation = (call: V1OperationCall): boolean =>
  call.method === "GET" || servesV1Write(call.operationId);

/**
 * Whether the operation runs as a write: every one but a GET, and the GETs
 * an account write answers (signed-in devices, which WorkOS lists).
 */
const runsAsWrite = (call: V1OperationCall): boolean =>
  call.method !== "GET" || servesV1Write(call.operationId);

/**
 * Runs one `/v1` operation for a caller already authorized, in its vault:
 * the `/v1` routes' and the MCP server's tool calls' (src/mcp) way in.
 */
export const v1Operation = (
  caller: V1Caller,
  call: V1OperationCall
): Effect.Effect<Response, VaultCallFailed, Vaults> => {
  if (!servesV1Operation(call)) {
    return Effect.succeed(v1Answer(501, notServedBody(call.operationId)));
  }
  if (
    (PUBLIC_API_OPERATIONS[call.operationId] as PublicApiOperationSpec)
      .access === "session" &&
    !caller.session
  ) {
    return Effect.succeed(
      v1Answer(403, {
        code: "SESSION_REQUIRED",
        error:
          "Sign in to a Teak app to do this; API keys and connected apps can't",
      })
    );
  }
  const { teakUserId } = caller;
  return Vaults.use((vaults) =>
    vaults.call(teakUserId, (vault) =>
      runsAsWrite(call)
        ? vault.serveWrite({
            kind: "v1",
            body: call.body,
            cardSource: caller.cardSource,
            idempotencyKey: call.idempotencyKey,
            operationId: call.operationId,
            params: call.params,
            session: caller.session,
            teakUserId,
            url: call.url,
          })
        : vault.serveRead({
            kind: "v1",
            operationId: call.operationId,
            params: call.params,
            session: caller.session,
            teakUserId,
            url: call.url,
          })
    )
  ).pipe(Effect.map(fromReadResponse));
};

/** {@link v1Operation} as a Promise that rejects as the vault threw. */
export const serveV1Operation = (
  env: Env,
  caller: V1Caller,
  call: V1OperationCall
): Promise<Response> =>
  runThrowingCause(Vaults.layer(env.USER_VAULT), v1Operation(caller, call));
