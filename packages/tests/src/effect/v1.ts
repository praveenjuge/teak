import { checkV1Answer } from "@teak/api/answerCheck";
import {
  makeV1Client,
  V1AnswerDrift,
  V1Bearer,
  type V1CallAnswer,
  type V1CallError,
  type V1CallInput,
} from "@teak/api/client";
import type { ApiOperation } from "@teak/api/openapi/build";
import { API_OPERATIONS } from "@teak/api/openapi/document";
import {
  matchPublicApiOperation,
  type PublicApiOperationId,
} from "@teak/shared/publicApiContract";
import { Context, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { TeakStack } from "./stack";

// `/v1` as the specs call it. `call` goes through the typed client made
// from the contract (`@teak/api/client`, Effect's `HttpApiClient`), the one
// the web app, SDK and CLI use; `send` is a raw request for specs that
// assert statuses and headers. Both hold every answer to the contract: an
// answer the contract doesn't describe, or a success status it doesn't
// list, fails the spec with `ContractDrift`. The credential is the scope's
// `V1Bearer` (see `as`).

/** An answer that doesn't fit the contract: a defect, so the spec fails. */
export class ContractDrift extends Error {
  override readonly name = "ContractDrift";
}

/** One raw answer: its status, headers and JSON body (null when empty). */
export interface V1Answer {
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

export interface SendOptions {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The request is one the contract doesn't list on purpose (an unknown
   * route, the wrong method, a preflight): its answer isn't held to it.
   */
  readonly offContract?: true;
}

type Method = "DELETE" | "GET" | "OPTIONS" | "PATCH" | "POST" | "PUT";

/** The success statuses an operation documents. */
export const documentedSuccess = (id: PublicApiOperationId): number[] => {
  const operation = API_OPERATIONS[id] as ApiOperation | undefined;
  if (!operation) {
    return [];
  }
  const main = operation.status ?? (operation.response ? 200 : 204);
  return [main, ...Object.keys(operation.orStatus ?? {}).map(Number)];
};

/**
 * What doesn't fit the contract in one answer to `method path`: an empty
 * list when it all fits, or when the path isn't a `/v1` operation.
 */
export const contractProblems = (
  method: string,
  path: string,
  status: number,
  body: unknown
): string[] => {
  const pathname = new URL(path, "http://api.invalid").pathname;
  const match = matchPublicApiOperation(method.toUpperCase(), pathname);
  if (!match) {
    return /^\/v1(\/|$)/.test(pathname)
      ? [`the contract has no ${method} ${pathname}`]
      : [];
  }
  const id = match.operationId;
  if (status < 400 && !documentedSuccess(id).includes(status)) {
    return [`${id} doesn't document a ${status} answer`];
  }
  return body === null ? [] : checkV1Answer(id, status, body);
};

export interface V1Shape {
  /** One operation through the typed client, answered as the contract decodes it. */
  readonly call: <Id extends PublicApiOperationId>(
    operationId: Id,
    input: V1CallInput<Id>
  ) => Effect.Effect<V1CallAnswer<Id>, V1CallError>;
  /** One raw request to `path` (`/v1/...`), its answer held to the contract. */
  readonly send: (
    method: Method,
    path: string,
    options?: SendOptions
  ) => Effect.Effect<V1Answer>;
}

export class V1 extends Context.Service<V1, V1Shape>()(
  "@teak/tests/effect/V1"
) {
  static readonly layer = Layer.effect(
    V1,
    Effect.gen(function* () {
      const { apiUrl } = yield* TeakStack;
      const http = yield* HttpClient.HttpClient;
      const client = yield* makeV1Client({ baseUrl: apiUrl });

      const call = <Id extends PublicApiOperationId>(
        operationId: Id,
        input: V1CallInput<Id>
      ) => {
        const drift: string[] = [];
        return client.call(operationId, input).pipe(
          Effect.provideService(V1AnswerDrift, (_, problem) => {
            drift.push(problem);
          }),
          Effect.tap(() =>
            drift.length > 0
              ? Effect.die(
                  new ContractDrift(
                    `${operationId} answered off contract: ${drift.join("; ")}`
                  )
                )
              : Effect.void
          ),
          Effect.withSpan(`v1 ${operationId}`)
        );
      };

      const send = Effect.fn("V1.send")(function* (
        method: Method,
        path: string,
        options: SendOptions = {}
      ) {
        const bearer = yield* V1Bearer;
        let request = HttpClientRequest.make(method)(`${apiUrl}${path}`).pipe(
          HttpClientRequest.setHeaders(options.headers ?? {})
        );
        if (bearer) {
          request = HttpClientRequest.bearerToken(request, bearer);
        }
        if (options.body !== undefined) {
          request = HttpClientRequest.bodyJsonUnsafe(request, options.body);
        }
        const response = yield* http.execute(request).pipe(Effect.orDie);
        const text = yield* response.text.pipe(Effect.orDie);
        const isJson =
          response.headers["content-type"]?.includes("application/json") ??
          false;
        const body: unknown = text && isJson ? JSON.parse(text) : null;
        const problems = options.offContract
          ? []
          : contractProblems(method, path, response.status, body);
        if (problems.length > 0) {
          return yield* Effect.die(
            new ContractDrift(
              `${method} ${path} answered ${response.status} off contract: ${problems.join("; ")}\n${text.slice(0, 2000)}`
            )
          );
        }
        return {
          body: isJson ? body : text,
          headers: response.headers,
          status: response.status,
        } satisfies V1Answer;
      });

      return V1.of({ call, send });
    })
  );
}

/** Runs `effect` signed in with `credential` (an API key or session token). */
export const as = (credential: string) =>
  Effect.provideService(V1Bearer, credential);
