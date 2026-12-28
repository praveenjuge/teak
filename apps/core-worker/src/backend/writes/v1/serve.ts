import type { PublicApiOperationId } from "@teak/api/contract";
import { Clock, Effect } from "effect";
import { EXPORT_V1_WRITES } from "../../../workflows/export/vault/app";
import { ACCOUNT_V1_WRITES } from "../../account/v1Writes";
import { CARD_HELPER_V1_WRITES } from "../../cards/v1/helperWrites";
import { CARD_V1_WRITES, V1_FAILURE_MESSAGES } from "../../cards/v1/writes";
import {
  FOLDER_V1_FAILURE_MESSAGES,
  FOLDER_V1_WRITES,
} from "../../folders/v1Writes";
import {
  HIGHLIGHT_V1_FAILURE_MESSAGES,
  HIGHLIGHT_V1_WRITES,
} from "../../highlights/v1Writes";
import { TRANSFER_V1_WRITES } from "../../jobs/v1Writes";
import { appOutcome, ReadError, type ReadResponse } from "../../reads/appApi";
import {
  type AnyV1Call,
  ERROR_STATUS,
  gatewayHeaders,
  respond,
  type V1Answer,
  V1Error,
} from "../../reads/v1/envelope";
import { TAG_V1_FAILURE_MESSAGES, TAG_V1_WRITES } from "../../tags/v1Writes";
import {
  UPLOAD_V1_FAILURE_MESSAGES,
  UPLOAD_V1_WRITES,
} from "../../uploads/registry";
import type { V1WriteScope } from "./call";

type AnyV1WriteCall = V1WriteScope & AnyV1Call;
type AnyV1Write = (call: AnyV1WriteCall) => Effect.Effect<V1Answer, unknown>;

// How a `/v1` write is answered: a handler's own refusal with its status,
// an app error (`appError`) by `ERROR_STATUS` (RATE_LIMITED with
// Retry-After), and anything else as the API's JSON 500 with the
// operation's failure message.

const rateLimitHeaders = (now: number, retryAt?: number, limit?: number) => {
  if (!(typeof retryAt === "number" && Number.isFinite(retryAt))) {
    return {};
  }
  const seconds = String(Math.max(1, Math.ceil((retryAt - now) / 1000)));
  return {
    ...(typeof limit === "number" && Number.isFinite(limit)
      ? { "RateLimit-Limit": String(limit) }
      : {}),
    "RateLimit-Remaining": "0",
    "RateLimit-Reset": seconds,
    "Retry-After": seconds,
  };
};

const failure = (
  error: unknown,
  fallbackMessage: string,
  now: number
): ReadResponse | Effect.Effect<ReadResponse> => {
  if (error instanceof V1Error) {
    return respond({
      status: error.status,
      body: { code: error.code, error: error.message, ...error.extras },
    });
  }
  if (error instanceof ReadError) {
    const payload = (error.data ?? {}) as {
      code?: unknown;
      limit?: unknown;
      message?: unknown;
      retryAt?: unknown;
    };
    const code =
      typeof payload.code === "string" ? payload.code : "BAD_REQUEST";
    const message =
      typeof payload.message === "string" ? payload.message : fallbackMessage;
    if (code === "RATE_LIMITED") {
      const retryAt =
        typeof payload.retryAt === "number" && Number.isFinite(payload.retryAt)
          ? payload.retryAt
          : undefined;
      return respond({
        status: 429,
        body: { code, error: message, ...(retryAt ? { retryAt } : {}) },
        headers: rateLimitHeaders(
          now,
          retryAt,
          typeof payload.limit === "number" ? payload.limit : undefined
        ),
      });
    }
    return respond({
      status: ERROR_STATUS.get(code) ?? 400,
      body: { code, error: message },
    });
  }
  return Effect.as(
    Effect.logError("[publicApi] operation failed", {
      error: error instanceof Error ? error.message : String(error),
    }),
    respond({
      status: 500,
      body: { code: "INTERNAL_ERROR", error: fallbackMessage },
    })
  );
};

const V1_WRITES = new Map(
  Object.entries({
    ...CARD_V1_WRITES,
    ...FOLDER_V1_WRITES,
    ...TAG_V1_WRITES,
    ...HIGHLIGHT_V1_WRITES,
    ...EXPORT_V1_WRITES,
    ...UPLOAD_V1_WRITES,
    ...ACCOUNT_V1_WRITES,
    ...CARD_HELPER_V1_WRITES,
    ...TRANSFER_V1_WRITES,
  }) as [PublicApiOperationId, AnyV1Write][]
);

const FAILURE_MESSAGES: Partial<Record<PublicApiOperationId, string>> = {
  ...V1_FAILURE_MESSAGES,
  ...FOLDER_V1_FAILURE_MESSAGES,
  ...TAG_V1_FAILURE_MESSAGES,
  ...HIGHLIGHT_V1_FAILURE_MESSAGES,
  ...UPLOAD_V1_FAILURE_MESSAGES,
};

export const servesV1Write = (operationId: PublicApiOperationId) =>
  V1_WRITES.has(operationId);

export const v1WriteAnswer = Effect.fn("v1WriteAnswer")(function* (
  operationId: PublicApiOperationId,
  call: AnyV1WriteCall
) {
  const handler = V1_WRITES.get(operationId);
  if (!handler) {
    return yield* Effect.die(
      new Error(`the backend has no write ${operationId}`)
    );
  }
  const fallback = FAILURE_MESSAGES[operationId] ?? "The request failed";
  return yield* appOutcome(() => handler(call)).pipe(
    Effect.map((outcome): ReadResponse => {
      const answer = outcome as V1Answer;
      return answer.status === 204
        ? { status: 204, body: "", headers: gatewayHeaders() }
        : respond(answer);
    }),
    Effect.catch(
      Effect.fnUntraced(function* (error) {
        const answer = failure(error, fallback, yield* Clock.currentTimeMillis);
        return Effect.isEffect(answer) ? yield* answer : answer;
      })
    )
  );
});
