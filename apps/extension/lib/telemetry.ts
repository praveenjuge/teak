import type {
  ClientEventCatalog,
  ClientEventName,
} from "@teak/shared/analytics";
import { createPostHogBatch } from "@teak/shared/posthog";
import { Data, Effect } from "effect";
import { browser } from "wxt/browser";
import { captureOwner } from "./captureOwner";
import { getPostHogProjectToken } from "./env";

type RecordEvents = (
  batch: ReturnType<typeof createPostHogBatch>,
  distinctId: string | undefined
) => void;

/** A PostHog batch could not be sent. Telemetry never fails a caller. */
class TelemetryNotSent extends Data.TaggedError("TelemetryNotSent")<{
  readonly cause: unknown;
}> {}

const send = (record: RecordEvents): Effect.Effect<void> =>
  Effect.gen(function* () {
    const token = getPostHogProjectToken();
    if (!token) {
      return;
    }
    const batch = createPostHogBatch({
      geoip: true,
      lib: "teak-extension",
      libVersion: browser.runtime.getManifest().version,
      platform: "web:javascript",
      token,
    });
    record(batch, yield* captureOwner);
    yield* Effect.tryPromise({
      try: () => batch.flush(),
      catch: (cause) => new TelemetryNotSent({ cause }),
    });
  }).pipe(Effect.ignore({ log: "Debug" }));

export const captureExtensionEvent = <Name extends ClientEventName>(
  event: Name,
  properties: ClientEventCatalog[Name] | Record<string, unknown>
): Effect.Effect<void> =>
  send((batch, distinctId) =>
    batch.capture({
      distinctId,
      event,
      properties: { ...properties, surface: "extension" },
    })
  );

export const captureExtensionException = (
  error: unknown,
  properties: Record<string, unknown> = {}
): Effect.Effect<void> =>
  send((batch, distinctId) =>
    batch.captureException(error, {
      distinctId,
      handled: false,
      properties: { ...properties, surface: "extension" },
    })
  );

export const reportUncaughtErrors = (
  scope: EventTarget,
  context: string
): void => {
  scope.addEventListener("error", (event) => {
    const { error, message } = event as ErrorEvent;
    Effect.runFork(captureExtensionException(error ?? message, { context }));
  });
  scope.addEventListener("unhandledrejection", (event) => {
    Effect.runFork(
      captureExtensionException((event as PromiseRejectionEvent).reason, {
        context,
      })
    );
  });
};
