import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { Effect } from "effect";
import { EXPORT_V1_WRITES } from "../../../workflows/export/vault/app";
import { ACCOUNT_V1_WRITES } from "../../account/v1Writes";
import { CARD_HELPER_V1_WRITES } from "../../cards/v1/helperWrites";
import {
  CARD_V1_WRITES,
  V1_FAILURE_MESSAGES,
  type V1Write,
  type V1WriteCall,
} from "../../cards/v1/writes";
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

// How a `/v1` write is answered: a handler's own refusal with its status,
// an app error (`appError`) by `V1_ERROR_STATUS` (RATE_LIMITED with
// Retry-After), and anything else as the API's JSON 500 with the
// operation's failure message.

/** `V1_ERROR_STATUS`: the codes the public API answers with more than 400. */
const V1_ERROR_STATUS: Partial<Record<string, number>> = {
  CONFLICT: 409,
  FOLDER_LIMIT: 409,
  HIGHLIGHT_LIMIT: 409,
  NO_ARTICLE: 409,
  QUOTE_NOT_FOUND: 422,
  LIMIT_REACHED: 409,
  NOT_FOUND: 404,
  NOT_IN_TRASH: 409,
  PAGE_SNAPSHOT_TOO_LARGE: 413,
  RULE_LIMIT: 409,
  SMART_FOLDER: 409,
  TAG_EXISTS: 409,
  TAG_OPERATION_RUNNING: 409,
  UNAUTHENTICATED: 401,
  BILLING_DISABLED: 409,
};

/** `buildRateLimitHeaders`. */
const rateLimitHeaders = (retryAt?: number, limit?: number) => {
  if (!(typeof retryAt === "number" && Number.isFinite(retryAt))) {
    return {};
  }
  const seconds = String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)));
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
  fallbackMessage: string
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
          retryAt,
          typeof payload.limit === "number" ? payload.limit : undefined
        ),
      });
    }
    return respond({
      status: V1_ERROR_STATUS[code] ?? 400,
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
  }) as [PublicApiOperationId, V1Write][]
);

const FAILURE_MESSAGES: Partial<Record<PublicApiOperationId, string>> = {
  ...V1_FAILURE_MESSAGES,
  ...FOLDER_V1_FAILURE_MESSAGES,
  ...TAG_V1_FAILURE_MESSAGES,
  ...HIGHLIGHT_V1_FAILURE_MESSAGES,
  ...UPLOAD_V1_FAILURE_MESSAGES,
};

/** Whether the backend serves this `/v1` write. */
export const servesV1Write = (operationId: PublicApiOperationId) =>
  V1_WRITES.has(operationId);

/** Runs one `/v1` write and answers it as the public API does. */
export const v1WriteAnswer = Effect.fn("v1WriteAnswer")(function* (
  operationId: PublicApiOperationId,
  call: V1WriteCall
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
    Effect.catch((error) => {
      const answer = failure(error, fallback);
      return Effect.isEffect(answer) ? answer : Effect.succeed(answer);
    })
  );
});

/** `v1WriteAnswer` as a Promise. */
export const runV1Write = (
  operationId: PublicApiOperationId,
  call: V1WriteCall
): Promise<ReadResponse> => Effect.runPromise(v1WriteAnswer(operationId, call));
