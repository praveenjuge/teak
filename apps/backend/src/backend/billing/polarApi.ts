import { Effect, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { vendorHttpClient } from "../../http/safeHttpClient";
import { readSecret, settings } from "../../services/config";

// The four Polar API calls billing makes: the checkout and portal links
// (src/backend/account/billing.ts), and the customer an account deletion
// removes (src/backend/account/deletion.ts). None is retried here: a
// repeated POST could make a second customer or checkout.

const POLAR_TIMEOUT = "15 seconds";

/** The API version the request and answer fields below belong to. */
const POLAR_VERSION = "2026-10";

export interface PolarApiEnv {
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
}

/** Polar refused a call, answered something else, or wasn't reached. */
export class PolarCallFailed extends Schema.TaggedError<PolarCallFailed>()(
  "PolarCallFailed",
  {
    message: Schema.String,
    /** The status Polar refused the call with. */
    status: Schema.optional(Schema.Number),
  }
) {}

const networkFailure = (reason: string) =>
  new PolarCallFailed({ message: `Polar API network error: ${reason}` });

/** Sends one call to Polar; an answer that isn't 2xx is a failure. */
const send = Effect.fnUntraced(function* <A>(
  env: PolarApiEnv,
  request: HttpClientRequest.HttpClientRequest,
  read: (
    response: HttpClientResponse.HttpClientResponse
  ) => Effect.Effect<A, PolarCallFailed>
) {
  const accessToken = readSecret(env, settings.polarAccessToken);
  if (!accessToken) {
    return yield* new PolarCallFailed({ message: "polar_not_configured" });
  }
  const origin =
    env.POLAR_SERVER === "production"
      ? "https://api.polar.sh"
      : "https://sandbox-api.polar.sh";
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(
      request.pipe(
        HttpClientRequest.prependUrl(origin),
        HttpClientRequest.bearerToken(accessToken),
        HttpClientRequest.setHeaders({
          "Polar-Version": POLAR_VERSION,
          "User-Agent": "teak-backend",
        })
      )
    )
    .pipe(Effect.mapError((error) => networkFailure(error.message)));
  if (response.status < 200 || response.status >= 300) {
    const detail = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    return yield* new PolarCallFailed({
      message: `Polar API returned an error: ${response.status} - ${detail}`,
      status: response.status,
    });
  }
  return yield* read(response);
});

const polarCall = <A>(
  env: PolarApiEnv,
  request: HttpClientRequest.HttpClientRequest,
  read: (
    response: HttpClientResponse.HttpClientResponse
  ) => Effect.Effect<A, PolarCallFailed>
): Effect.Effect<A, PolarCallFailed> =>
  send(env, request, read).pipe(
    Effect.timeoutOrElse({
      duration: POLAR_TIMEOUT,
      orElse: () => Effect.fail(networkFailure("timed out")),
    }),
    Effect.provide(vendorHttpClient()),
    Effect.withSpan("Polar.call")
  );

/** The answer's JSON, decoded; Teak reads only the fields it uses. */
const answer = <A>(schema: Schema.Codec<A, unknown>) => {
  const decode = Schema.decodeUnknownEffect(schema);
  return (response: HttpClientResponse.HttpClientResponse) =>
    response.json.pipe(
      Effect.flatMap(decode),
      Effect.mapError(
        (error) =>
          new PolarCallFailed({
            message: `Polar API answered something unexpected: ${error.message}`,
          })
      )
    );
};

const post = (path: string, body: unknown) =>
  HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body));

const CreatedCustomer = answer(Schema.Struct({ id: Schema.NonEmptyString }));
const CreatedCheckout = answer(Schema.Struct({ url: Schema.NonEmptyString }));
const CreatedSession = answer(
  Schema.Struct({ customer_portal_url: Schema.NonEmptyString })
);

/** Makes a customer, and answers its ID. */
export const createPolarCustomer = (
  env: PolarApiEnv,
  customer: { email: string; metadata: Record<string, string> }
) =>
  polarCall(env, post("/v1/customers/", customer), CreatedCustomer).pipe(
    Effect.map(({ id }) => id)
  );

/**
 * Deletes a customer; one that is already gone is done. `anonymize` also
 * clears the personal details Polar keeps on its orders.
 */
export const deletePolarCustomer = (
  env: PolarApiEnv,
  customerId: string,
  { anonymize = false }: { anonymize?: boolean } = {}
): Effect.Effect<void, PolarCallFailed> =>
  polarCall(
    env,
    HttpClientRequest.delete(
      `/v1/customers/${encodeURIComponent(customerId)}`
    ).pipe(HttpClientRequest.setUrlParams(anonymize ? { anonymize } : {})),
    () => Effect.void
  ).pipe(
    Effect.catchIf(
      (failed) => failed.status === 404,
      () => Effect.void
    )
  );

/** Starts a checkout, and answers its page's address. */
export const createPolarCheckout = (
  env: PolarApiEnv,
  checkout: {
    allow_discount_codes: boolean;
    customer_id: string;
    products: string[];
    return_url: string;
    success_url: string;
  }
) =>
  polarCall(env, post("/v1/checkouts/", checkout), CreatedCheckout).pipe(
    Effect.map(({ url }) => url)
  );

/** Opens the billing portal for a customer, and answers its address. */
export const createPolarPortal = (
  env: PolarApiEnv,
  session: { customer_id: string; return_url: string }
) =>
  polarCall(env, post("/v1/customer-sessions/", session), CreatedSession).pipe(
    Effect.map(({ customer_portal_url }) => customer_portal_url)
  );
