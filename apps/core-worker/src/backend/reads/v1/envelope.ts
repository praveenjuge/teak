import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect } from "effect";
import { uuidUnsafe } from "../../../services/crypto";
import {
  APP_ERROR_STATUS,
  appOutcome,
  InvalidCursorError,
  ReadError,
  type ReadResponse,
} from "../appApi";
import type { ReadContext } from "../context";

// The public API's envelope in the backend: a handler answers a status and a JSON body; an error with a code
// answers `{ code, error, ...extras }` with that status; anything else is
// the API's JSON 500. Every answer carries the gateway's CORS headers and a
// request ID (`withPublicApiGatewayHeaders`).

/** One authorized `/v1` read, as its handler receives it. */
export interface V1Call {
  /** Decoded path parameters, by the names in the operation's path. */
  params: Readonly<Record<string, string>>;
  /** The query string. */
  query: URLSearchParams;
  /** The request's URL: answers build links from it. */
  url: string;
}

export interface V1Answer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

export type V1Read = (
  ctx: ReadContext,
  call: V1Call
) => Promise<V1Answer> | V1Answer | Effect.Effect<V1Answer, unknown>;

export type V1Reads = Partial<Record<PublicApiOperationId, V1Read>>;

/** A refusal with the public API's code, status and extra fields. */
export class V1Error extends Error {
  readonly code: string;
  readonly extras: Record<string, unknown>;
  readonly status: number;

  constructor(
    status: number,
    code: string,
    message: string,
    extras: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "V1Error";
    this.code = code;
    this.extras = extras;
    this.status = status;
  }
}

export const v1Json = (status: number, body: unknown): V1Answer => ({
  status,
  body,
});

/** The headers every `/v1` answer carries (`withPublicApiGatewayHeaders`). */
export const gatewayHeaders = (): [string, string][] => [
  ...Object.entries(PUBLIC_API_CORS_HEADERS),
  ["X-Request-Id", uuidUnsafe()],
];

/** A `/v1` answer as it leaves the backend, with the gateway's headers. */
export const respond = (answer: V1Answer): ReadResponse => ({
  status: answer.status,
  body: JSON.stringify(answer.body),
  headers: [
    ["Cache-Control", "no-store"],
    ["Content-Type", "application/json; charset=utf-8"],
    ...Object.entries(answer.headers ?? {}),
    ...gatewayHeaders(),
  ],
});

/** A `/v1` read's failure as the public API answers it. */
const v1ReadFailure = (error: unknown): Effect.Effect<ReadResponse> => {
  if (error instanceof V1Error) {
    return Effect.succeed(
      respond(
        v1Json(error.status, {
          code: error.code,
          error: error.message,
          ...error.extras,
        })
      )
    );
  }
  if (error instanceof ReadError) {
    // An AppError: its code and the status `APP_ERROR_STATUS` gives it.
    const data = (error.data ?? {}) as { code?: unknown };
    const code = typeof data.code === "string" ? data.code : "BAD_REQUEST";
    return Effect.succeed(
      respond(
        v1Json(APP_ERROR_STATUS.get(code) ?? 400, {
          code,
          error: error.message,
        })
      )
    );
  }
  if (error instanceof InvalidCursorError) {
    return Effect.succeed(
      respond(
        v1Json(400, {
          code: "INVALID_INPUT",
          error: "Query parameter `cursor` is invalid",
        })
      )
    );
  }
  return Effect.as(
    Effect.logError("[publicApi] operation failed", {
      error: error instanceof Error ? error.message : String(error),
    }),
    respond(
      v1Json(500, { code: "INTERNAL_ERROR", error: "The request failed" })
    )
  );
};

/** Runs one `/v1` read and answers it as the public API does. */
export const v1ReadAnswer = Effect.fn("v1ReadAnswer")(function* (
  read: V1Read,
  ctx: ReadContext,
  call: V1Call
) {
  return yield* appOutcome(() => read(ctx, call)).pipe(
    Effect.map((answer) => respond(answer as V1Answer)),
    Effect.catch(v1ReadFailure)
  );
});

/** `v1ReadAnswer` as a Promise. */
export const runV1Read = (
  read: V1Read,
  ctx: ReadContext,
  call: V1Call
): Promise<ReadResponse> => Effect.runPromise(v1ReadAnswer(read, ctx, call));
