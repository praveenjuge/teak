import { checkV1Answer } from "@teak/api/answerCheck";
import {
  TeakApi,
  V1_AREAS,
  V1Auth,
  V1Connect,
  V1Session,
  v1OperationsIn,
} from "@teak/api/httpApi";
import { decodeRequest } from "@teak/api/issues";
import {
  checkV1Body,
  checkV1Query,
  type V1Refusal,
} from "@teak/api/requestCheck";
import { BootstrapAccountRequest } from "@teak/api/schemas/account";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { Cause, Context, Data, Effect, Layer, Option, Scope } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import type { JWTVerifyGetKey } from "jose";
import { failureOf, fromPromise } from "../../../boundary/entry";
import { errorMessage } from "../../../errors";
import type { Bindings, TeakConfig } from "../../../services";
import { authConfig } from "../../account/reads";
import { bootstrap } from "../../auth/bootstrap";
import { edgeHandoffFor, handedOffCaller } from "../../auth/edgeHandoff";
import { oauthDisconnect } from "../../auth/oauthDisconnect";
import { apiRequestLimit, invalidAuthLimit } from "../../auth/rateLimits";
import { authorizedCaller, type V1Caller } from "../../auth/v1Caller";
import { bearerToken, checkSessionToken } from "../../auth/workosSession";
import type { Env } from "../../env";
import { notServedBody } from "../serve";
import {
  servesV1Operation,
  type V1OperationCall,
  v1Answer,
  v1Operation,
} from "./operation";

// `/v1` served from `TeakApi` (packages/api) with `HttpApiBuilder`. The
// contract routes each request to its operation, `V1Auth` checks the
// credential, and the contract decodes the query and the JSON body. The
// vault still answers every operation from the raw request, as it always
// has, so answers don't change; where the contract and the vault disagree
// on an input, the vault's answer stands and the disagreement is logged
// (`[v1] contract drift`), so the contract can take over the parsing.

/** The request being served, and what the handlers need beside it. */
interface V1RequestState {
  /** The caller `V1Auth` authorized, once it has. */
  caller?: V1Caller;
  readonly env: Env;
  /** A failure a handler raised, handed back to the route as it was. */
  failure?: Cause.Cause<unknown>;
  readonly keySet: JWTVerifyGetKey;
  readonly operationId: PublicApiOperationId;
  readonly params: Readonly<Record<string, string>>;
  /** The Worker's own `Request`: the edge's handoff is keyed by it. */
  readonly request: Request;
}

class V1Request extends Context.Service<V1Request, V1RequestState>()(
  "teak/V1Request"
) {}

/**
 * The request served now. The router is built once per isolate, so
 * per-request services reach the handlers through the fiber, not the
 * router's layer.
 */
const currentRequest = Effect.serviceOption(V1Request).pipe(
  Effect.map(Option.getOrThrow)
);

/** An effect whose services `runEntryPoint` provides with every request. */
const perRequest = <A, E>(
  effect: Effect.Effect<A, E, Bindings | TeakConfig>
): Effect.Effect<A, E> => effect as Effect.Effect<A, E>;

/** Operations that run before, or without, a Teak account. */
const NO_CALLER = new Set<PublicApiOperationId>([
  "bootstrapAccount",
  "disconnectOAuthConsent",
  "getAuthConfig",
]);

/**
 * The credential, checked as the edge or `authorizedCaller` checks it, and the
 * request limit for keys and Connect clients: the caller, or the refusal.
 */
const authorize = (state: V1RequestState) =>
  Effect.gen(function* () {
    const { env, keySet, request } = state;
    // The edge proxy checked the credential already, unless it was a
    // Teak app's session (or the request didn't come through it).
    const handoff = edgeHandoffFor(request);
    const caller =
      handedOffCaller(handoff, "api") ??
      (yield* authorizedCaller(env, request, "api", { keySet }).pipe(
        Effect.orDie
      ));
    if (!("teakUserId" in caller)) {
      // A credential that didn't check out spends the shared limit.
      const limited =
        caller.status === 401
          ? yield* invalidAuthLimit(env, handoff).pipe(Effect.orDie)
          : null;
      const refusal = limited ?? caller;
      return v1Answer(refusal.status, refusal.body, refusal.headers);
    }
    // A Teak app's own calls are limited as the app API's are, by the
    // vault's write limits; the per-credential request limit is for keys
    // and Connect clients.
    if (!caller.session) {
      const limited = yield* apiRequestLimit(caller).pipe(Effect.orDie);
      if (limited) {
        return v1Answer(limited.status, limited.body, limited.headers);
      }
    }
    state.caller = caller;
    return caller;
  });

const checkCaller = <E, R>(
  httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) =>
  Effect.gen(function* () {
    const state = yield* currentRequest;
    if (NO_CALLER.has(state.operationId)) {
      return yield* httpEffect;
    }
    // An operation the backend doesn't serve says so to anyone.
    if (
      !servesV1Operation({
        method: state.request.method,
        operationId: state.operationId,
      })
    ) {
      return HttpServerResponse.fromWeb(
        v1Answer(501, notServedBody(state.operationId))
      );
    }
    const caller = yield* perRequest(authorize(state));
    if (caller instanceof Response) {
      return HttpServerResponse.fromWeb(caller);
    }
    return yield* httpEffect;
  });

/**
 * Every credential is checked the same way, whichever scheme the
 * operation names: `authorize` tells keys, Connect tokens and Teak app
 * sessions apart, and refuses one an operation doesn't take.
 */
const V1AuthLive = Layer.mergeAll(
  Layer.succeed(V1Auth, { bearerAuth: checkCaller }),
  Layer.succeed(V1Session, { session: checkCaller }),
  Layer.succeed(V1Connect, { connectRevocation: checkCaller })
);

/**
 * The operations whose query and body the contract decodes: a request it
 * refuses is answered here, as the vault would answer it, without reaching
 * the vault. `contractParity.test.ts` holds each to the vault's answers.
 * Every other operation's input is still judged by the vault, and the
 * contract's view is only logged where the two disagree.
 */
export const CONTRACT_DECODES: ReadonlySet<PublicApiOperationId> = new Set([
  "addCardsToFolder",
  "bulkCards",
  "createApiKey",
  "createCheckout",
  "createCard",
  "createFolder",
  "createHighlight",
  "createImport",
  "createPageSnapshotUpload",
  "createThumbnailUpload",
  "createUpload",
  "deleteCard",
  "deleteTag",
  "findDuplicateCard",
  "getCard",
  "getCardContent",
  "getHiddenCards",
  "listCardChanges",
  "listCardLinkSuggestions",
  "listCardLinkTargets",
  "listCards",
  "listConnections",
  "listLibraryCards",
  "listSessions",
  "listTopSites",
  "mergeTags",
  "prepareMultipartUpload",
  "previewFolderRule",
  "recordImportPart",
  "recordMultipartPart",
  "refreshCardMediaUrl",
  "removeCardsFromFolder",
  "renameTag",
  "reorderPinnedCards",
  "requestLibraryMeaning",
  "requestLibraryRelevance",
  "resumeImport",
  "setCardFavorite",
  "setCardFolders",
  "setCardPinned",
  "setCardThumbnail",
  "setEmailSaving",
  "startLinkPaste",
  "undoCardThumbnail",
  "updateCard",
  "updateFolder",
  "updateHighlight",
  "updateMe",
]);

/** Logs where the contract and the vault judged an input differently. */
const noteDrift = (
  operationId: PublicApiOperationId,
  refusal: V1Refusal | null,
  response: Response
) =>
  Effect.gen(function* () {
    if (refusal !== null && response.status < 400) {
      yield* Effect.logWarning("[v1] contract drift").pipe(
        Effect.annotateLogs({
          operationId,
          contract: refusal.error,
          vault: response.status,
        })
      );
      return;
    }
    if (refusal === null && response.status === 400) {
      const body = yield* Effect.promise(() =>
        response
          .clone()
          .json()
          .catch(() => null)
      );
      const code = (body as { code?: unknown } | null)?.code;
      if (code === "INVALID_INPUT" || code === "BAD_REQUEST") {
        yield* Effect.logWarning("[v1] contract drift").pipe(
          Effect.annotateLogs({
            operationId,
            contract: "accepted",
            vault: String((body as { error?: unknown }).error),
          })
        );
      }
    }
  });

/** One answer in this many is checked against the contract. */
const ANSWER_CHECK_RATE = 0.05;

/**
 * Logs an answer the contract doesn't describe (`[v1] answer drift`): the
 * typed clients decode answers with the same schemas. A sample of answers
 * is checked, so a busy isolate doesn't spend its time on it.
 */
const noteAnswerDrift = (
  operationId: PublicApiOperationId,
  response: Response,
  sample = Math.random()
) =>
  Effect.gen(function* () {
    if (sample >= ANSWER_CHECK_RATE || response.status === 204) {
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

/**
 * One operation: refused by the contract where it decodes the operation's
 * input, otherwise answered by the vault from the raw request.
 */
const serveOperation = (state: V1RequestState) =>
  Effect.gen(function* () {
    const { env, keySet, operationId, request } = state;
    switch (operationId) {
      // A Connect grant's disconnect answers with no body and needs no
      // live token, so it runs outside the vault.
      case "disconnectOAuthConsent":
        return yield* oauthDisconnect(env, request).pipe(Effect.orDie);
      // Sign-in's settings need no credential and no vault.
      case "getAuthConfig":
        return v1Answer(200, authConfig({ env }));
      // A new sign-in has no account, so no vault, until this links one.
      case "bootstrapAccount":
        return yield* v1Bootstrap(env, request, keySet);
      default:
        break;
    }
    const call: V1OperationCall = {
      body:
        request.method === "GET"
          ? ""
          : yield* fromPromise(() => request.text()),
      idempotencyKey: request.headers.get("Idempotency-Key"),
      method: request.method,
      operationId,
      params: { ...state.params },
      url: request.url,
    };
    if (!servesV1Operation(call)) {
      return v1Answer(501, notServedBody(operationId));
    }
    const caller = state.caller ?? (yield* authorize(state));
    if (caller instanceof Response) {
      return caller;
    }
    const refusal =
      checkV1Query(operationId, new URL(request.url)) ??
      (call.method === "GET" ? null : checkV1Body(operationId, call.body));
    if (refusal && CONTRACT_DECODES.has(operationId)) {
      return v1Answer(400, refusal);
    }
    const response = yield* v1Operation(caller, call);
    yield* noteDrift(operationId, refusal, response);
    yield* noteAnswerDrift(operationId, response);
    return response;
  });

/**
 * A handler: the vault's answer, or the failure kept for the route, so it
 * reaches `runEntryPoint` as the vault raised it.
 */
const handler = () =>
  Effect.gen(function* () {
    const state = yield* currentRequest;
    const exit = yield* Effect.exit(perRequest(serveOperation(state)));
    if (exit._tag === "Failure") {
      state.failure = exit.cause;
      return HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.fromWeb(exit.value);
  });

const GroupsLive = V1_AREAS.map(
  (area) =>
    HttpApiBuilder.group(TeakApi, area, (handlers) => {
      let served = handlers as unknown as {
        handleRaw: (id: string, run: () => unknown) => typeof served;
      };
      for (const id of v1OperationsIn(area)) {
        served = served.handleRaw(id, handler);
      }
      return served as never;
    }) as Layer.Layer<never>
).reduce((all, group) => Layer.merge(all, group));

const V1ApiLive = HttpApiBuilder.layer(TeakApi).pipe(
  Layer.provide(GroupsLive),
  Layer.provide(V1AuthLive),
  Layer.provide(HttpServer.layerServices)
);

type V1App = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  HttpServerRequest.HttpServerRequest | Scope.Scope
>;

let built: V1App | undefined;

/** The router, built once per isolate; its scope lives as long. */
const v1App = (): V1App => {
  built ??= Effect.runSync(
    HttpRouter.toHttpEffect(V1ApiLive as Layer.Layer<never>).pipe(
      Effect.provideService(Scope.Scope, Scope.makeUnsafe())
    )
  ) as V1App;
  return built;
};

/** Whether `HttpApiBuilder` stopped at the contract's decoding. */
const refusedByContract = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) =>
      (Cause.isDieReason(reason) &&
        HttpApiError.HttpApiSchemaError.is(reason.defect)) ||
      (Cause.isFailReason(reason) &&
        HttpApiError.HttpApiSchemaError.is(reason.error))
  );

/**
 * Serves one `/v1` request for an operation the contract lists, through
 * `TeakApi`. Where `HttpApiBuilder` refuses the query, the
 * request is judged again as the vault reads it.
 */
export const serveV1 = (options: {
  env: Env;
  keySet: JWTVerifyGetKey;
  operationId: PublicApiOperationId;
  params: Readonly<Record<string, string>>;
  request: Request;
}) =>
  Effect.gen(function* () {
    const state: V1RequestState = { ...options };
    const exit = yield* v1App().pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(options.request)
      ),
      Effect.provideService(V1Request, state),
      Effect.scoped,
      Effect.exit
    );
    if (state.failure) {
      return yield* Effect.failCause(state.failure);
    }
    if (exit._tag === "Success") {
      return HttpServerResponse.toWeb(exit.value);
    }
    // The builder reads a repeated parameter as a list where the vault
    // takes its first value: judge the request as the vault reads it.
    if (!refusedByContract(exit.cause)) {
      return yield* Effect.failCause(exit.cause);
    }
    return yield* serveOperation(state);
  });

/** The body isn't JSON. */
class InvalidJsonBody extends Data.TaggedError("InvalidJsonBody") {}

/** Setting up the account failed. */
class BootstrapFailed extends Data.TaggedError("BootstrapFailed")<{
  cause: unknown;
}> {}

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
    const args = decodeRequest(BootstrapAccountRequest, body);
    if ("error" in args) {
      return v1Answer(400, { code: "INVALID_INPUT", error: args.error });
    }
    const result = yield* bootstrap(env, verified.claims, args.value).pipe(
      Effect.catchCause((cause) =>
        Effect.fail(new BootstrapFailed({ cause: failureOf(cause) }))
      )
    );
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
