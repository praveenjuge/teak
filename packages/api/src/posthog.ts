import {
  buildExceptionProperties,
  POSTHOG_INGEST_HOST,
  type PostHogCaptureInput,
  type PostHogEvent,
  type PostHogExceptionInput,
  type PostHogProperties,
  type StackPlatform,
} from "@teak/shared/posthog";
import {
  ignoreTelemetryError,
  scrubTelemetryValue,
} from "@teak/shared/telemetry";
import { Effect } from "effect";

const DEFAULT_TIMEOUT_MS = 2000;
const ANONYMOUS_DISTINCT_ID = "teak-anonymous";

export interface PostHogBatchOptions {
  fetch?: typeof fetch;
  /**
   * Lets PostHog geolocate events from the sender's IP. Only a batch sent
   * from the person's own device (the extension) sets it: from a server, the
   * IP is the data center's, and GeoIP would write it onto the person.
   */
  geoip?: boolean;
  host?: string;
  lib: string;
  libVersion?: string;
  platform?: StackPlatform;
  timeoutMs?: number;
  token: string | undefined;
}

export interface PostHogBatch {
  capture: (input: PostHogCaptureInput) => void;
  captureException: (error: unknown, input?: PostHogExceptionInput) => void;
  readonly enabled: boolean;
  flush: Effect.Effect<boolean>;
  readonly size: number;
}

export const createPostHogBatch = (
  options: PostHogBatchOptions
): PostHogBatch => {
  const token = options.token?.trim();
  let host = options.host ?? POSTHOG_INGEST_HOST;
  while (host.endsWith("/")) {
    host = host.slice(0, -1);
  }
  const platform = options.platform ?? "node:javascript";
  let queue: PostHogEvent[] = [];

  const enqueue = (input: PostHogCaptureInput, raw?: PostHogProperties) => {
    if (!token) {
      return;
    }
    ignoreTelemetryError(() => {
      const distinctId = input.distinctId || ANONYMOUS_DISTINCT_ID;
      queue.push({
        distinct_id: distinctId,
        event: input.event,
        properties: {
          ...(raw ??
            (scrubTelemetryValue(input.properties ?? {}) as PostHogProperties)),
          $lib: options.lib,
          ...(options.geoip ? {} : { $geoip_disable: true }),
          ...(options.libVersion ? { $lib_version: options.libVersion } : {}),
          ...(input.distinctId ? {} : { $process_person_profile: false }),
          ...(input.set ? { $set: input.set } : {}),
        },
        timestamp: input.timestamp ?? new Date().toISOString(),
        ...(input.uuid ? { uuid: input.uuid } : {}),
      });
    });
  };

  return {
    capture: (input) => enqueue(input),
    captureException: (error, input = {}) => {
      if (!token) {
        return;
      }
      ignoreTelemetryError(() =>
        enqueue(
          { distinctId: input.distinctId, event: "$exception" },
          buildExceptionProperties(error, {
            handled: input.handled,
            platform,
            properties: input.properties,
          })
        )
      );
    },
    get enabled() {
      return Boolean(token);
    },
    flush: Effect.suspend(() => {
      if (!token || queue.length === 0) {
        return Effect.succeed(false);
      }
      const batch = queue;
      queue = [];
      const send = options.fetch ?? globalThis.fetch;
      return Effect.tryPromise((signal) =>
        send(`${host}/batch/`, {
          body: JSON.stringify({ api_key: token, batch }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
          signal,
        })
      ).pipe(
        Effect.tap(({ body }) =>
          body
            ? Effect.ignore(Effect.tryPromise(() => body.cancel()))
            : Effect.void
        ),
        Effect.map((response) => response.ok),
        Effect.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        Effect.orElseSucceed(() => false)
      );
    }),
    get size() {
      return queue.length;
    },
  };
};

/** For Promise telemetry consumers, absorb synchronous throws and rejections alike. */
export const ignoreTelemetryErrorAsync = (
  record: () => Promise<unknown>
): Promise<boolean> =>
  Effect.runPromise(Effect.isSuccess(Effect.tryPromise(() => record())));
