import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input } from "@teak/api/httpApi";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/service/publicApiHeaders";
import { Effect } from "effect";
import { uuidUnsafe } from "../../../services/crypto";
import {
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

/** One operation's request, as the contract decoded it. */
export type V1Call<Id extends PublicApiOperationId> = V1Input<Id> & {
  readonly url: string;
};

/** Any operation's request, where the operation isn't known. */
export interface AnyV1Call {
  readonly body: unknown;
  readonly params: Readonly<Record<string, string>>;
  readonly query: unknown;
  readonly url: string;
}

export type AnyV1Read = (
  ctx: ReadContext,
  call: AnyV1Call
) => Effect.Effect<V1Answer, unknown>;

export interface V1Answer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

export type V1Read<Id extends PublicApiOperationId> = (
  ctx: ReadContext,
  call: V1Call<Id>
) => Effect.Effect<V1Answer, unknown>;

export type V1Reads = {
  readonly [Id in PublicApiOperationId]?: V1Read<Id>;
};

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

/** The status of each error code the API answers with other than 400. */
export const ERROR_STATUS = new Map<string, number>([
  ["BILLING_DISABLED", 409],
  ["CONFLICT", 409],
  ["FOLDER_LIMIT", 409],
  ["HIGHLIGHT_LIMIT", 409],
  ["NO_ARTICLE", 409],
  ["QUOTE_NOT_FOUND", 422],
  ["LIMIT_REACHED", 409],
  ["NOT_FOUND", 404],
  ["NOT_IN_TRASH", 409],
  ["PAGE_SNAPSHOT_TOO_LARGE", 413],
  ["RULE_LIMIT", 409],
  ["SMART_FOLDER", 409],
  ["TAG_EXISTS", 409],
  ["TAG_OPERATION_RUNNING", 409],
  ["RATE_LIMITED", 429],
  ["UNAUTHENTICATED", 401],
]);

export const v1Json = (status: number, body: unknown): V1Answer => ({
  status,
  body,
});

export const gatewayHeaders = (): [string, string][] => [
  ...Object.entries(PUBLIC_API_CORS_HEADERS),
  ["X-Request-Id", uuidUnsafe()],
];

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
    // Its code, and the status `ERROR_STATUS` gives it.
    const data = (error.data ?? {}) as { code?: unknown };
    const code = typeof data.code === "string" ? data.code : "BAD_REQUEST";
    return Effect.succeed(
      respond(
        v1Json(ERROR_STATUS.get(code) ?? 400, {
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

export const v1ReadAnswer = Effect.fn("v1ReadAnswer")(function* (
  read: AnyV1Read,
  ctx: ReadContext,
  call: AnyV1Call
) {
  return yield* appOutcome(() => read(ctx, call)).pipe(
    Effect.map((answer) => respond(answer as V1Answer)),
    Effect.catch(v1ReadFailure)
  );
});
