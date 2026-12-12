import { Effect, flow, Option } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { runSpec } from "../effect/suite";
import { contractProblems } from "../effect/v1";
import { env } from "./env";

// Every answer `apiFetch` gets from a `/v1` operation is held to the
// contract (`packages/api`): a JSON answer must decode with the
// operation's Effect Schema for its status, as the typed client
// (`HttpApiClient`) decodes it, and a success must be a status the
// operation documents. The OpenAPI document is written from the same
// schemas, so the API specs prove the two agree.

const isV1 = (path: string) => /^\/v1(\/|$|\?)/.test(path);

// Hermetic suites answer every request with their own fakes, not the API.
const hermetic = process.env.TEAK_E2E_HERMETIC === "1";

/** Throws when a `/v1` answer doesn't fit the contract. */
const checkAnswer = Effect.fn("checkApiAnswer")(function* (
  path: string,
  method: string,
  response: Response
) {
  if (hermetic || !isV1(path)) {
    return;
  }
  const isJson = response.headers
    .get("content-type")
    ?.includes("application/json");
  const text = yield* Effect.promise(() => response.clone().text());
  const body: unknown = isJson && text ? JSON.parse(text) : null;
  const problems = contractProblems(method, path, response.status, body);
  if (problems.length > 0) {
    throw new Error(
      `${method} ${path} answered ${response.status} off contract: ${problems.join("; ")}\n${text.slice(0, 2000)}`
    );
  }
});
export const checkApiAnswer = flow(checkAnswer, Effect.runPromise);

// Keep the original web Response for specs that inspect headers or read it twice.
export const requestWeb = Effect.fn("requestWeb")(function* (
  url: string,
  init: RequestInit = {}
) {
  const client = yield* HttpClient.HttpClient;
  const { method, headers, body, ...options } = init;
  const request = HttpClientRequest.fromWeb(
    new Request(url, { method, headers })
  );
  const answer = yield* client
    .execute(
      body === null || body === undefined
        ? request
        : HttpClientRequest.setBody(request, HttpBody.raw(body))
    )
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, options),
      // Hermetic fetch handlers assert on the request. Surface their original assertion.
      Effect.catch((error) =>
        hermetic && error.cause !== undefined
          ? Effect.die(error.cause)
          : Effect.fail(error)
      )
    );
  return Option.getOrThrow(HttpClientResponse.toWeb(answer));
});

export const apiRequest = Effect.fn("apiRequest")(function* (
  path: string,
  apiKey: string,
  init: RequestInit = {}
) {
  // The origin is the fixed local API; tests pass only literal paths.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = yield* requestWeb(`${env.apiUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  yield* checkAnswer(path, init.method ?? "GET", response);
  return response;
});
export const apiFetch = (
  path: string,
  apiKey: string,
  init: RequestInit = {}
) => runSpec(apiRequest(path, apiKey, init), init.signal ?? undefined);
