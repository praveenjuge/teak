/** A minimal Cloudflare v4 API client shared by the WAF and R2 scripts. */
import { Context, Data, Effect, Layer, Schedule, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

const API = "https://api.cloudflare.com/client/v4";

/** The Cloudflare account that holds Teak's Workers, R2 buckets and Workers AI. */
export const CLOUDFLARE_ACCOUNT_ID = "dd19e45b8f2f3cc0393cc2deb51fa27d";

/** A call the API refused, or whose answer wasn't the documented shape. */
export class CloudflareCallFailed extends Data.TaggedError(
  "CloudflareCallFailed"
)<{ readonly message: string }> {}

const Envelope = Schema.Struct({
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String }))
  ),
  result: Schema.optional(Schema.Unknown),
  success: Schema.Boolean,
});

export interface CallOptions<A> {
  /** Answers `result: null` on a 404 instead of failing. */
  readonly allowMissing?: boolean;
  readonly body?: unknown;
  /** The shape of the envelope's `result`. */
  readonly result: Schema.Decoder<A>;
}

export class CloudflareApi extends Context.Service<
  CloudflareApi,
  {
    readonly call: <A>(
      method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
      path: string,
      options: CallOptions<A>
    ) => Effect.Effect<
      { result: A | null; status: number },
      CloudflareCallFailed
    >;
  }
>()("@teak/scripts/cloudflare/CloudflareApi") {
  /**
   * Calls the API with `token`. Rate limits, 5xx answers and network errors
   * are retried with backoff (Retry-After respected), four times at most.
   */
  static readonly layer = (token: string) =>
    Layer.effect(
      CloudflareApi,
      Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest((request) =>
            request.pipe(
              // The origin is the fixed Cloudflare API; callers pass literal
              // API paths.
              HttpClientRequest.prependUrl(API),
              HttpClientRequest.bearerToken(token),
              HttpClientRequest.acceptJson
            )
          ),
          HttpClient.retryTransient({
            schedule: Schedule.exponential("500 millis"),
            times: 4,
          })
        );
        const decode = (
          response: HttpClientResponse.HttpClientResponse,
          label: string
        ) =>
          response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Envelope)),
            Effect.mapError(
              () =>
                new CloudflareCallFailed({
                  message: `${label} failed: ${response.status} with no Cloudflare answer`,
                })
            )
          );
        return CloudflareApi.of({
          call: Effect.fnUntraced(function* <A>(
            method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
            path: string,
            options: CallOptions<A>
          ) {
            const label = `${method} ${path}`;
            const request = HttpClientRequest.make(method)(path);
            const response = yield* client
              .execute(
                options.body === undefined
                  ? request
                  : HttpClientRequest.bodyJsonUnsafe(request, options.body)
              )
              .pipe(
                Effect.mapError(
                  (error) =>
                    new CloudflareCallFailed({
                      message: `${label} failed: ${error.message}`,
                    })
                )
              );
            if (response.status === 404 && options.allowMissing) {
              return { result: null, status: 404 };
            }
            const payload = yield* decode(response, label);
            if (!payload.success) {
              const reason = payload.errors
                ?.map((error) => error.message)
                .join("; ");
              return yield* new CloudflareCallFailed({
                message: `${label} failed: ${reason ?? response.status}`,
              });
            }
            const result = yield* Schema.decodeUnknownEffect(options.result)(
              payload.result
            ).pipe(
              Effect.mapError(
                (issue) =>
                  new CloudflareCallFailed({
                    message: `${label} answered an unexpected result: ${issue.message}`,
                  })
              )
            );
            return { result, status: response.status };
          }),
        });
      })
    );
}

/** Ignores what a write answers. */
export const AnyResult = Schema.Unknown;
