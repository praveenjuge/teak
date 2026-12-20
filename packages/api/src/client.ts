import { Context, Data, Effect, Layer, Result, Schema } from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import {
  HttpApi,
  HttpApiClient,
  type HttpApiEndpoint,
  HttpApiMiddleware,
} from "effect/http-api";
import type { PublicApiOperationId } from "./contract";
import {
  TeakApi,
  V1_GROUP_OF,
  V1Auth,
  V1Connect,
  type V1EndpointOf,
  V1Session,
} from "./httpApi";
import { explainFirstIssue } from "./issues";
import { V1TracePropagation } from "./tracePropagation";
import {
  hasWebOnlyFields,
  withoutWebOnlyFields,
  withWebOnlyFields,
} from "./webOnly";

// A typed `/v1` client made from `TeakApi` with `HttpApiClient`: the web
// app, the SDK and the CLI send every call through it. The contract builds
// each request (path, query and body encoded by the operation's schemas)
// and decodes each answer with the operation's success schema.
//
// What the client leaves to the API: it encodes without the contract's
// checks (`disableChecks`), so an input the API refuses is refused by the
// API, in the API's words; and an answer the contract doesn't describe
// (a newer API, say) is still returned as sent, and reported through
// `V1AnswerDrift`, rather than failing the call.

/** The bearer credential sent with the calls in this scope. */
export const V1Bearer = Context.Reference<string | undefined>(
  "@teak/api/client/V1Bearer",
  { defaultValue: () => undefined }
);

/** Headers sent with the calls in this scope (Idempotency-Key, User-Agent). */
export const V1Headers = Context.Reference<Readonly<Record<string, string>>>(
  "@teak/api/client/V1Headers",
  { defaultValue: () => ({}) }
);

/** Told about an answer the contract doesn't describe; it's returned as sent. */
export const V1AnswerDrift = Context.Reference<
  (operationId: PublicApiOperationId, problem: string) => void
>("@teak/api/client/V1AnswerDrift", { defaultValue: () => () => undefined });

/** The API answered with a status outside 2xx: its status, headers and body. */
export class V1Refused extends Data.TaggedError("V1Refused")<{
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
  readonly text: string;
}> {}

/** The request couldn't be built from the input (a value of the wrong kind). */
export class V1InputRejected extends Data.TaggedError("V1InputRejected")<{
  readonly message: string;
}> {}

/** The API answered 2xx with a body that isn't JSON. */
export class V1AnswerUnreadable extends Data.TaggedError("V1AnswerUnreadable")<{
  readonly status: number;
}> {}

/** What a call can fail with. */
export type V1CallError =
  | V1Refused
  | V1InputRejected
  | V1AnswerUnreadable
  | HttpClientError.HttpClientError;

const bearer = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.map(Effect.service(V1Bearer), (token) =>
    token ? HttpClientRequest.bearerToken(request, token) : request
  );

const sendWithBearer: HttpApiMiddleware.HttpApiMiddlewareClient<
  never,
  never,
  never
> = ({ next, request }) => Effect.flatMap(bearer(request), next);

/** The three security schemes all send the scope's bearer credential. */
export const V1ClientSecurity: Layer.Layer<
  | HttpApiMiddleware.ForClient<V1Auth>
  | HttpApiMiddleware.ForClient<V1Session>
  | HttpApiMiddleware.ForClient<V1Connect>
> = Layer.mergeAll(
  HttpApiMiddleware.layerClient(V1Auth, sendWithBearer),
  HttpApiMiddleware.layerClient(V1Session, sendWithBearer),
  HttpApiMiddleware.layerClient(V1Connect, sendWithBearer)
);

/**
 * `TeakApi` as the client sends it: the API judges the input, not the
 * client; and an answer with a key the contract doesn't name is read as
 * sent (see `readAnswer`), not stripped of it.
 */
const ClientApi = TeakApi.annotate(HttpApi.PayloadParseOptions, {
  disableChecks: true,
})
  .annotate(HttpApi.QueryParseOptions, { disableChecks: true })
  .annotate(HttpApi.SuccessParseOptions, { onExcessProperty: "error" });

type Endpoint<Id extends PublicApiOperationId> = V1EndpointOf<Id>;

/**
 * What a call to an operation takes: its path parameters, query and body.
 * A query may be left out where the operation needs none of it.
 */
export type V1CallInput<Id extends PublicApiOperationId> =
  Exclude<
    HttpApiEndpoint.ClientRequest<
      Endpoint<Id>["~Params"],
      Endpoint<Id>["~Query"],
      Endpoint<Id>["~Payload"],
      Endpoint<Id>["~Headers"],
      "response-only"
    >,
    void
  > extends infer Input
    ? Omit<Input, "responseMode" | "sseOptions" | "query"> &
        Partial<Pick<Input, "query" & keyof Input>>
    : never;

/** What a call to an operation answers. */
export type V1CallAnswer<Id extends PublicApiOperationId> =
  HttpApiClient.SuccessType<Endpoint<Id>["~Success"]>;

type AnyMethod = (
  request: unknown
) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>;

/** A client for `TeakApi`, ready to call any operation by its id. */
export interface V1Client {
  readonly call: <Id extends PublicApiOperationId>(
    operationId: Id,
    input: V1CallInput<Id>
  ) => Effect.Effect<V1CallAnswer<Id>, V1CallError>;
}

/** Fails a call answered outside 2xx with {@link V1Refused}. */
const refuseOutside2xx = (
  client: HttpClient.HttpClient
): HttpClient.HttpClient.With<HttpClientError.HttpClientError | V1Refused> =>
  client.pipe(
    HttpClient.mapRequestEffect((request) =>
      Effect.map(Effect.service(V1Headers), (headers) =>
        HttpClientRequest.setHeaders(request, headers)
      )
    ),
    HttpClient.transformResponse((response) =>
      Effect.flatMap(response, (answer) =>
        answer.status >= 200 && answer.status < 300
          ? Effect.succeed(answer)
          : Effect.flatMap(answer.text, (text) =>
              Effect.fail(
                new V1Refused({
                  headers: answer.headers,
                  status: answer.status,
                  text,
                })
              )
            )
      )
    )
  );

type Decoder = (
  response: HttpClientResponse.HttpClientResponse
) => Effect.Effect<unknown, unknown>;

const decoders = new Map<PublicApiOperationId, Decoder>();

const decoderOf = (id: PublicApiOperationId): Decoder => {
  let decoder = decoders.get(id);
  if (!decoder) {
    decoder = HttpApiClient.decodeResponse(ClientApi, {
      group: V1_GROUP_OF[id],
      endpoint: id as never,
    } as never) as unknown as Decoder;
    decoders.set(id, decoder);
  }
  return decoder;
};

const isDecodeError = (error: unknown) =>
  (error as { _tag?: string })._tag === "HttpClientError" &&
  (error as { reason?: { _tag?: string } }).reason?._tag === "DecodeError";

/** A 2xx status the contract doesn't name for the operation. */
const isUndeclaredStatus = (error: unknown) =>
  isDecodeError(error) &&
  (error as { reason: { description?: string } }).reason.description ===
    "undeclared status code";

/**
 * `readContractAnswer` for an operation whose answer can hold the web app's
 * own keys (`./webOnly.ts`): decoded without them, then given them back.
 */
const readAnswer = (
  id: PublicApiOperationId,
  response: HttpClientResponse.HttpClientResponse
) =>
  hasWebOnlyFields(id)
    ? Effect.gen(function* () {
        const text = yield* response.text;
        const parsed = Result.try(() => JSON.parse(text) as unknown);
        const { body, extras } = Result.isSuccess(parsed)
          ? withoutWebOnlyFields(id, parsed.success)
          : { body: undefined, extras: new Map() };
        const decoded = yield* readContractAnswer(
          id,
          HttpClientResponse.fromWeb(
            response.request,
            new Response(extras.size > 0 ? JSON.stringify(body) : text, {
              headers: response.headers,
              status: response.status,
            })
          )
        );
        return withWebOnlyFields(decoded, extras);
      })
    : readContractAnswer(id, response);

/**
 * The answer decoded by the contract, or as sent where it doesn't fit: a
 * body the schema refuses, or a 2xx status it doesn't name.
 */
const readContractAnswer = (
  id: PublicApiOperationId,
  response: HttpClientResponse.HttpClientResponse
) =>
  decoderOf(id)(response).pipe(
    Effect.catch((error) =>
      Schema.isSchemaError(error) || isUndeclaredStatus(error)
        ? Effect.gen(function* () {
            const report = yield* Effect.service(V1AnswerDrift);
            report(
              id,
              Schema.isSchemaError(error)
                ? explainFirstIssue(error.issue)
                : `status ${response.status} isn't in the contract`
            );
            return yield* response.json;
          })
        : Effect.fail(error)
    ),
    Effect.mapError((error) =>
      isDecodeError(error)
        ? new V1AnswerUnreadable({ status: response.status })
        : error
    )
  );

/**
 * A `/v1` client against `baseUrl` (`https://teakvault.com/api`, say),
 * sending through the `HttpClient` in context.
 */
export const makeV1Client = (options: {
  baseUrl: string;
}): Effect.Effect<V1Client, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const httpClient = refuseOutside2xx(yield* HttpClient.HttpClient);
    const client = (yield* HttpApiClient.makeWith(ClientApi, {
      baseUrl: options.baseUrl,
      httpClient,
    }).pipe(Effect.provide(V1ClientSecurity))) as unknown as Record<
      string,
      Record<string, AnyMethod>
    >;
    const call = (id: PublicApiOperationId, input: object) => {
      const method = client[V1_GROUP_OF[id]]?.[id];
      if (!method) {
        return Effect.die(new Error(`${id} isn't in TeakApi`));
      }
      return method({
        query: {},
        ...input,
        responseMode: "response-only",
      }).pipe(
        Effect.mapError((error) =>
          Schema.isSchemaError(error)
            ? new V1InputRejected({ message: explainFirstIssue(error.issue) })
            : error
        ),
        Effect.flatMap((response) => readAnswer(id, response)),
        // Trace headers only where the app exports its traces
        // (`traceExport` in ./tracing.ts); the API's CORS rules take them.
        Effect.provideServiceEffect(
          HttpClient.TracerPropagationEnabled,
          Effect.service(V1TracePropagation)
        )
      );
    };
    return { call } as unknown as V1Client;
  });
