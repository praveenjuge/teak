import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import {
  APP_ERROR_STATUS,
  InvalidCursorError,
  ReadError,
  type ReadResponse,
} from "../appApi";
import type { ReadContext } from "../context";

// The public API's envelope on teak-api, as `publicApi/http` answers on
// Convex: a handler answers a status and a JSON body; an error with a code
// answers `{ code, error, ...extras }` with that status; anything else is
// the API's JSON 500. Every answer carries the gateway's CORS headers and a
// request ID (`withPublicApiGatewayHeaders`).

/** One authorized `/v1` read, as its handler receives it. */
export interface V1Call {
  /** Decoded path parameters, by the names in the operation's path. */
  params: Readonly<Record<string, string>>;
  /** The query string. */
  query: URLSearchParams;
  /** The request's URL: answers build links from it, as Convex's do. */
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
) => Promise<V1Answer> | V1Answer;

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
  ["X-Request-Id", crypto.randomUUID()],
];

/** A `/v1` answer as it leaves teak-api, with the gateway's headers. */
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

/** Runs one `/v1` read and answers it as the public API does. */
export const runV1Read = async (
  read: V1Read,
  ctx: ReadContext,
  call: V1Call
): Promise<ReadResponse> => {
  try {
    return respond(await read(ctx, call));
  } catch (error) {
    if (error instanceof V1Error) {
      return respond(
        v1Json(error.status, {
          code: error.code,
          error: error.message,
          ...error.extras,
        })
      );
    }
    if (error instanceof ReadError) {
      // A ConvexError, as `mapConvexErrorToResponse` answers it.
      const data = (error.data ?? {}) as { code?: unknown };
      const code = typeof data.code === "string" ? data.code : "BAD_REQUEST";
      return respond(
        v1Json(APP_ERROR_STATUS.get(code) ?? 400, {
          code,
          error: error.message,
        })
      );
    }
    if (error instanceof InvalidCursorError) {
      return respond(
        v1Json(400, {
          code: "INVALID_INPUT",
          error: "Query parameter `cursor` is invalid",
        })
      );
    }
    console.error("[publicApi] operation failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return respond(
      v1Json(500, { code: "INTERNAL_ERROR", error: "The request failed" })
    );
  }
};
