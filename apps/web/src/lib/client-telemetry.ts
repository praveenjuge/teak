// Starts PostHog and routes analytics and client errors to it. The client
// entry imports this before the app hydrates.
import { configureAnalytics } from "@teak/shared/analytics";
import { configureClientTelemetry } from "@teak/shared/clientTelemetry";
import { traceAppApi } from "./appApi";
import { startPostHog, withPostHog } from "./posthog-client";
import { releaseProperties } from "./posthog-config";
import { appApiBase } from "./public-env";

startPostHog(
  import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN,
  releaseProperties({
    commitSha: import.meta.env.VITE_PUBLIC_COMMIT_SHA,
    version: import.meta.env.VITE_PUBLIC_APP_VERSION,
  })
);

configureAnalytics({
  capture: (event, properties) =>
    withPostHog((posthog) => posthog.capture(event, properties)),
});

configureClientTelemetry({
  captureException: (error, attributes) =>
    withPostHog((posthog) => posthog.captureException(error, attributes)),
});

// Traces go where analytics does: only when PostHog runs here.
const apiBase = appApiBase();
if (import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN && apiBase) {
  traceAppApi(() =>
    import("./clientTracing").then(({ webTraceExport }) =>
      webTraceExport(apiBase, import.meta.env.VITE_PUBLIC_APP_VERSION)
    )
  );
}
