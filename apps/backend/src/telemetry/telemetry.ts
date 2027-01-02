import { cutText } from "@teak/shared/text/cutText";
import { createPostHogBatch } from "@teak/api/posthog";
import { parseCardObjectKey } from "@teak/shared/files/storage";
import { BACKEND_POSTHOG_LIB } from "@teak/shared/telemetry/posthog";
import { Effect } from "effect";
import type { AnalyticsEventItem } from "../protocol";
import { readSecret, settings } from "../services/config";
import { reportError } from "../services/errorReporting";

export interface TelemetryEnvVars {
  POSTHOG_PROJECT_TOKEN?: string;
}

interface WaitUntil {
  waitUntil: (promise: Promise<unknown>) => void;
}

export { createWorkerBatch, workerEventProperties } from "./workerBatch";

const sendException = (
  env: TelemetryEnvVars,
  ctx: WaitUntil | undefined,
  error: unknown,
  properties: Record<string, unknown>
): Promise<void> =>
  reportError(
    env,
    error,
    properties,
    ctx ? (promise) => ctx.waitUntil(promise) : undefined
  );

/**
 * Sends the backend's queued analytics events in one `/batch/` request, as
 * backend events (`$lib: teak-backend`). A failed request is
 * tried once more; each event's UUID keeps PostHog from counting it twice.
 */
export const sendBackendEvents = (
  env: TelemetryEnvVars,
  events: AnalyticsEventItem[]
): Effect.Effect<boolean> =>
  Effect.gen(function* (): Effect.fn.Return<boolean> {
    const token = readSecret(env, settings.posthogProjectToken);
    if (events.length === 0 || !token) {
      return false;
    }
    const send = () => {
      const batch = createPostHogBatch({
        lib: BACKEND_POSTHOG_LIB,
        platform: "node:javascript",
        token,
      });
      for (const item of events) {
        batch.capture({
          distinctId: item.distinctId,
          event: item.event,
          properties: {
            ...item.properties,
            ...(item.appVersion ? { $app_version: item.appVersion } : {}),
          },
          set: item.set,
          timestamp: item.timestamp,
          uuid: item.uuid,
        });
      }
      return batch.flush;
    };
    const attempt = Effect.suspend(send);
    return (yield* attempt) || (yield* attempt);
  });

const MAX_CONTEXT_STRING_LENGTH = 256;

const bounded = (value: string): string =>
  value.length <= MAX_CONTEXT_STRING_LENGTH
    ? value
    : cutText(value, MAX_CONTEXT_STRING_LENGTH);

export const reportInternalOpError = (
  env: TelemetryEnvVars,
  ctx: WaitUntil | undefined,
  op: string,
  error: unknown,
  objectKey: string
): Promise<void> => {
  const { cardId, role } = parseCardObjectKey(objectKey);
  return sendException(env, ctx, error, {
    ...(cardId ? { "card.id": cardId } : {}),
    "files.op": op,
    ...(objectKey ? { "object.key": bounded(objectKey) } : {}),
    ...(role ? { "object.role": role } : {}),
  });
};

export const reportUnhandledError = (
  env: TelemetryEnvVars,
  ctx: WaitUntil,
  error: unknown,
  request?: Request
): Promise<void> =>
  sendException(
    env,
    ctx,
    error,
    request
      ? {
          "http.method": request.method.toUpperCase(),
          "http.path": bounded(new URL(request.url).pathname),
        }
      : {}
  );

const OTLP_PATH = "/otlp/v1/";
const UPSTREAM_STATUSES = new Set([502, 503, 504]);

/**
 * Whether an answer is a failure of this Worker's to report. The trace and
 * metric exports (`backend/tracing/otlpProxy.ts`) answer with PostHog's own
 * status, or a 502 or 504 when it can't be reached in time: PostHog being
 * slow is no fault here. A 500 there is still this Worker's.
 */
export const isServerFault = (request: Request, response: Response): boolean =>
  response.status >= 500 &&
  !(
    UPSTREAM_STATUSES.has(response.status) &&
    new URL(request.url).pathname.includes(OTLP_PATH)
  );

/**
 * A request the Worker answered with a 5xx. Most failures are caught where
 * they happen and answered as a 500 or 503, so nothing throws; this is how
 * they reach error tracking. The ray ID finds the request in Workers Logs.
 */
export const reportServerErrorResponse = (
  env: TelemetryEnvVars,
  ctx: WaitUntil,
  request: Request,
  response: Response
): Promise<void> => {
  const path = new URL(request.url).pathname;
  const error = new Error(`HTTP ${response.status}`);
  error.name = "HttpServerError";
  const method = request.method.toUpperCase();
  return sendException(env, ctx, error, {
    $exception_fingerprint: `http-${response.status}-${method}-${path.split("/").slice(0, 4).join("/")}`,
    "cf.ray": request.headers.get("cf-ray") ?? undefined,
    "http.method": method,
    "http.path": bounded(path),
    "http.status": response.status,
  });
};

export const reportBackgroundError = (
  env: TelemetryEnvVars,
  ctx: WaitUntil | undefined,
  error: unknown,
  context: { task: string; [key: string]: string | number | boolean }
): Promise<void> =>
  sendException(env, ctx, error, {
    ...Object.fromEntries(
      Object.entries(context).map(([key, value]) => [
        key,
        typeof value === "string" ? bounded(value) : value,
      ])
    ),
  });
