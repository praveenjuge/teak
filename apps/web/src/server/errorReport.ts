import { Cause, Effect, ErrorReporter } from "effect";
import { webRuntime } from "./runtime";

/**
 * Whether the request failed only because the browser went away (a closed
 * tab, a navigation that cancelled a request). workerd then
 * aborts the request's signal and rejects what was still reading it with an
 * `AbortError`.
 */
export const clientDisconnected = (error: unknown, request: Request) =>
  request.signal.aborted ||
  (error instanceof Error && error.name === "AbortError");

export const requestAnnotations = (request: Request) => ({
  method: request.method,
  route: new URL(request.url).pathname,
});

/**
 * Reports a failure of `request` through the runtime's error reporter
 * (PostHog), unless the browser gave up on it. The reporter never sends the
 * same error twice, so one reported where it was caught
 * and again by the Worker entry goes out once.
 */
export const reportRequestFailure = (
  cause: Cause.Cause<unknown>,
  request: Request
): Effect.Effect<void> =>
  clientDisconnected(Cause.squash(cause), request)
    ? Effect.void
    : ErrorReporter.report(cause).pipe(
        Effect.annotateLogs(requestAnnotations(request))
      );

/**
 * `reportRequestFailure` for code that answers without failing: the report is sent in the background, after the response.
 */
export function reportServerError(error: unknown, request: Request) {
  webRuntime.runFork(reportRequestFailure(Cause.die(error), request));
}
