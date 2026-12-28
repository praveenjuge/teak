import { checkV1Answer } from "@teak/api/answerCheck";
import type { PublicApiOperationId } from "@teak/api/contract";
import { decodeV1Request } from "@teak/api/requestCheck";
import { Data, Effect, Random } from "effect";
import { failureOf, fromPromise } from "../../../boundary/entry";
import { errorMessage } from "../../../errors";
import { authConfig } from "../../account/reads";
import { bootstrap } from "../../auth/bootstrap";
import { edgeHandoffFor, handedOffCaller } from "../../auth/edgeHandoff";
import type { KeySet } from "../../auth/jwksCache";
import { oauthDisconnect } from "../../auth/oauthDisconnect";
import { invalidAuthLimit } from "../../auth/rateLimits";
import { authorizedCaller } from "../../auth/v1Caller";
import { bearerToken, checkSessionToken } from "../../auth/workosSession";
import type { Env } from "../../env";
import { notServedBody } from "../serve";
import {
  limitedAnswer,
  servesV1Operation,
  v1Answer,
  v1Operation,
} from "./operation";

// One `/v1` request over HTTP: its credential is checked first, then
// `v1Operation` decodes it with the contract and runs it in the caller's
// vault. A few operations need no caller, or check their own.

interface V1Request {
  readonly env: Env;
  readonly keySet: KeySet;
  readonly operationId: PublicApiOperationId;
  readonly params: Readonly<Record<string, string>>;
  readonly request: Request;
}

/**
 * The credential, checked as the edge or `authorizedCaller` checks it: the
 * caller, or the refusal. The call that runs the operation charges the
 * caller's request limit (./operation.ts).
 */
const authorize = ({ env, keySet, request }: V1Request) =>
  Effect.gen(function* () {
    // The edge proxy checked the credential already, unless it was a
    // Teak app's session (or the request didn't come through it).
    const handoff = edgeHandoffFor(request);
    const caller =
      handedOffCaller(handoff, "api") ??
      (yield* authorizedCaller(env, request, "api", { keySet }).pipe(
        Effect.orDie
      ));
    if ("teakUserId" in caller) {
      return caller;
    }
    // A credential that didn't check out spends the shared limit.
    const limited =
      caller.status === 401
        ? yield* invalidAuthLimit(env, handoff).pipe(Effect.orDie)
        : null;
    const refusal = limited ?? caller;
    return v1Answer(refusal.status, refusal.body, refusal.headers);
  });

const ANSWER_CHECK_RATE = 0.05;

/**
 * Logs an answer the contract doesn't describe (`[v1] answer drift`): the
 * typed clients decode answers with the same schemas. A sample of answers
 * is checked, so a busy isolate doesn't spend its time on it.
 */
const noteAnswerDrift = (
  operationId: PublicApiOperationId,
  response: Response
) =>
  Effect.gen(function* () {
    if (response.status === 204 || (yield* Random.next) >= ANSWER_CHECK_RATE) {
      return;
    }
    const body = yield* Effect.promise(() =>
      response
        .clone()
        .json()
        .catch(() => undefined)
    );
    const problems =
      body === undefined
        ? ["the body isn't JSON"]
        : checkV1Answer(operationId, response.status, body);
    if (problems.length > 0) {
      yield* Effect.logWarning("[v1] answer drift").pipe(
        Effect.annotateLogs({
          operationId,
          status: response.status,
          problems: problems.join("; "),
        })
      );
    }
  });

const callerOperation = (options: V1Request) =>
  Effect.gen(function* () {
    const { operationId, params, request } = options;
    const { method } = request;
    // An operation the backend doesn't serve says so to anyone.
    if (!servesV1Operation({ method, operationId })) {
      return v1Answer(501, notServedBody(operationId));
    }
    const caller = yield* authorize(options);
    if (caller instanceof Response) {
      return caller;
    }
    const response = yield* v1Operation(caller, {
      body: method === "GET" ? "" : yield* fromPromise(() => request.text()),
      idempotencyKey: request.headers.get("Idempotency-Key"),
      method,
      operationId,
      params: { ...params },
      url: request.url,
    });
    yield* noteAnswerDrift(operationId, response);
    return response;
  }).pipe(Effect.catchTag("ApiRequestLimited", limitedAnswer));

export const serveV1 = (options: V1Request) => {
  const { env, keySet, operationId, request } = options;
  switch (operationId) {
    case "disconnectOAuthConsent":
      return oauthDisconnect(env, request).pipe(Effect.orDie);
    // Sign-in's settings need no credential and no vault.
    case "getAuthConfig":
      return Effect.succeed(v1Answer(200, authConfig({ env })));
    case "bootstrapAccount":
      return v1Bootstrap(env, request, keySet);
    default:
      return callerOperation(options);
  }
};

class BootstrapFailed extends Data.TaggedError("BootstrapFailed")<{
  cause: unknown;
}> {}

const v1Bootstrap = (env: Env, request: Request, keys: KeySet) =>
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
    const decoded = decodeV1Request("bootstrapAccount", {
      body: text.trim() ? text : "{}",
      params: {},
      query: new URLSearchParams(),
    });
    if ("refusal" in decoded) {
      return v1Answer(400, decoded.refusal);
    }
    const { body } = decoded.input;
    const result = yield* bootstrap(env, verified.claims, body).pipe(
      Effect.catchCause((cause) =>
        Effect.fail(new BootstrapFailed({ cause: failureOf(cause) }))
      )
    );
    return v1Answer(200, result);
  }).pipe(
    Effect.catchTags({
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
