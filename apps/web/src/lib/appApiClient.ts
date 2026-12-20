import {
  makeV1Client,
  V1AnswerDrift,
  V1Bearer,
  type V1CallError,
  type V1CallInput,
  type V1Client,
  V1Headers,
} from "@teak/api/client";
import type { PublicApiOperationId } from "@teak/api/contract";
import { v1ReadsBody } from "@teak/api/httpApi";
import type { V1Input, V1Result } from "@teak/api/operations";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import { Effect, Layer, Predicate, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  AppApi,
  currentTokenSource,
  currentWorkerTransport,
  sessionRejected,
  type WorkerTransport,
} from "./appApiSession";
import { appApiBase } from "./public-env";
import { V1Failed, type V1Failure, V1Refusal } from "./v1Errors";

/**
 * `AppApi` itself: each call goes through the typed client made from the
 * API's contract (`@teak/api/client`, Effect's `HttpApiClient`). It is its
 * own chunk, loaded by `AppApi.layer` (`appApi.ts`), because the contract's
 * schemas are a large part of the app's JavaScript and the first page
 * renders from the server's answers without them.
 */

const workerFetch = (transport: WorkerTransport): typeof fetch =>
  ((input: RequestInfo | URL, init?: RequestInit) =>
    transport.fetch(new Request(input, init))) as typeof fetch;

const refusedBody = (text: string): Record<string, unknown> => {
  const parsed = Result.try(() => JSON.parse(text) as unknown);
  if (Result.isFailure(parsed)) {
    return {};
  }
  const body = parsed.success;
  return Predicate.isObject(body) && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
};

const failureOf = (operationId: string, error: V1CallError): V1Failure => {
  switch (error._tag) {
    case "V1Refused": {
      const { code, error: message, ...details } = refusedBody(error.text);
      if (typeof code !== "string" || code === "") {
        return new V1Failed({
          message:
            typeof message === "string"
              ? message
              : `The request failed (${error.status})`,
          operationId,
          status: error.status,
        });
      }
      return new V1Refusal({
        code,
        details,
        message: typeof message === "string" ? message : code,
        operationId,
        status: error.status,
      });
    }
    case "V1InputRejected":
      return new V1Refusal({
        code: "INVALID_INPUT",
        details: {},
        message: error.message,
        operationId,
        status: 400,
      });
    case "V1AnswerUnreadable":
      return new V1Failed({
        message: `Teak answered ${error.status} with malformed JSON`,
        operationId,
        status: error.status,
      });
    default: {
      const cause =
        error.reason._tag === "TransportError" &&
        error.reason.cause instanceof Error
          ? error.reason.cause
          : error;
      return new V1Failed({ cause, message: cause.message, operationId });
    }
  }
};

const definedOnly = (query: object) =>
  Object.fromEntries(
    Object.entries(query).filter(
      ([, value]) => value !== undefined && value !== null
    )
  );

const asSent = (body: unknown): unknown => JSON.parse(JSON.stringify(body));

/** An answer the contract doesn't describe still reaches the screen. */
const reportAnswerDrift = (operationId: string, problem: string) => {
  console.warn(`[v1] ${operationId} answered outside the contract: ${problem}`);
};

export const appApiLayer = Layer.effect(
  AppApi,
  Effect.gen(function* () {
    let client: V1Client | undefined;
    const clientOf = Effect.suspend(() => {
      if (client) {
        return Effect.succeed(client);
      }
      const baseUrl = appApiBase();
      if (!baseUrl) {
        return Effect.die(
          new Error("Missing VITE_PUBLIC_API_URL (run: bun run setup)")
        );
      }
      return makeV1Client({ baseUrl }).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.tap((made) =>
          Effect.sync(() => {
            client = made;
          })
        )
      );
    });

    const send = <Id extends PublicApiOperationId>(
      operationId: Id,
      input: V1Input<Id>,
      token: string | null,
      fetchImpl: typeof fetch
    ) =>
      Effect.gen(function* () {
        const { params, query, body } = input as {
          body?: unknown;
          params?: Record<string, string>;
          query?: object;
        };
        const readsBody = v1ReadsBody(operationId);
        const answer = yield* (yield* clientOf)
          .call(operationId, {
            ...(params ? { params } : {}),
            ...(query ? { query: definedOnly(query) } : {}),
            ...(readsBody ? { payload: asSent(body ?? {}) } : {}),
          } as V1CallInput<Id>)
          .pipe(
            Effect.provideService(V1Bearer, token ?? undefined),
            Effect.provideService(V1Headers, {
              [TEAK_CLIENT_HEADER]: "web",
            }),
            Effect.provideService(V1AnswerDrift, reportAnswerDrift),
            Effect.provideService(FetchHttpClient.Fetch, fetchImpl),
            Effect.mapError((error) => failureOf(operationId, error))
          );
        return (answer ?? null) as V1Result<Id>;
      });

    const unauthorized = (error: V1Failure) =>
      error._tag === "V1Refusal" && error.status === 401;

    const call = <Id extends PublicApiOperationId>(
      operationId: Id,
      input: V1Input<Id>
    ): Effect.Effect<V1Result<Id>, V1Failure> =>
      Effect.gen(function* () {
        const transport = currentWorkerTransport();
        if (transport) {
          const token = yield* Effect.promise(() => transport.token());
          return yield* send(operationId, input, token, workerFetch(transport));
        }
        const source = yield* currentTokenSource;
        const token = yield* source({ forceRefresh: false });
        return yield* send(operationId, input, token, globalThis.fetch).pipe(
          Effect.catchIf(
            (error) => unauthorized(error) && token !== null,
            () =>
              source({ forceRefresh: true }).pipe(
                Effect.flatMap((fresh) =>
                  send(operationId, input, fresh, globalThis.fetch)
                ),
                Effect.tapError((error) =>
                  unauthorized(error)
                    ? Effect.sync(sessionRejected)
                    : Effect.void
                )
              )
          )
        );
      }).pipe(
        Effect.withSpan(`v1 ${operationId}`, {
          attributes: { "teak.v1.operation": operationId },
        })
      );

    return AppApi.of({ call });
  })
);
