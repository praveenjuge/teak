import { parseCardObjectKey } from "@teak/shared/files/storage";
import { BACKEND_POSTHOG_LIB, createPostHogBatch } from "@teak/shared/posthog";
import packageJson from "../package.json";
import type { AnalyticsEventItem } from "./protocol";

export interface TelemetryEnvVars {
  POSTHOG_PROJECT_TOKEN?: string;
}

interface WaitUntil {
  waitUntil: (promise: Promise<unknown>) => void;
}

/**
 * The batch every event the Worker sends about itself goes in: its exceptions
 * and the workflow events (`workflows/telemetry.ts`).
 */
export const createWorkerBatch = (
  env: TelemetryEnvVars,
  options: { fetch?: typeof fetch } = {}
) =>
  createPostHogBatch({
    ...(options.fetch ? { fetch: options.fetch } : {}),
    lib: "teak-files-worker",
    libVersion: packageJson.version,
    platform: "node:javascript",
    token: env.POSTHOG_PROJECT_TOKEN,
  });

/** The properties every Worker event carries beside its own. */
export const workerEventProperties = (
  properties: object
): Record<string, unknown> => ({
  ...properties,
  $app_version: packageJson.version,
  surface: "files-worker",
});

const sendException = async (
  env: TelemetryEnvVars,
  ctx: WaitUntil | undefined,
  error: unknown,
  properties: Record<string, unknown>
): Promise<void> => {
  const batch = createWorkerBatch(env);
  if (!batch.enabled) {
    return;
  }
  batch.captureException(error, {
    properties: workerEventProperties(properties),
  });
  const sent = batch.flush();
  if (ctx) {
    ctx.waitUntil(sent);
    return;
  }
  await sent;
};

/**
 * Sends the backend's queued analytics events in one `/batch/` request, as
 * backend events (`$lib: teak-backend`). A failed request is
 * tried once more; each event's UUID keeps PostHog from counting it twice.
 */
export const sendBackendEvents = async (
  env: TelemetryEnvVars,
  events: AnalyticsEventItem[]
): Promise<boolean> => {
  if (events.length === 0 || !env.POSTHOG_PROJECT_TOKEN) {
    return false;
  }
  const send = () => {
    const batch = createPostHogBatch({
      lib: BACKEND_POSTHOG_LIB,
      platform: "node:javascript",
      token: env.POSTHOG_PROJECT_TOKEN,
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
    return batch.flush();
  };
  return (await send()) || (await send());
};

const MAX_CONTEXT_STRING_LENGTH = 256;

const bounded = (value: string): string =>
  value.length <= MAX_CONTEXT_STRING_LENGTH
    ? value
    : value.slice(0, MAX_CONTEXT_STRING_LENGTH);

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
  const error = new Error(`HTTP ${response.status}`);
  error.name = "HttpServerError";
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  return sendException(env, ctx, error, {
    // One issue per status and resource (`/api/v1/cards`), not per card id.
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
