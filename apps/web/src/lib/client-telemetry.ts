// Starts PostHog and routes analytics and client errors to it. The client
// entry imports this before the app hydrates.
import { configureAnalytics } from "@teak/shared/telemetry/analytics";
import { configureClientTelemetry } from "@teak/shared/telemetry/clientTelemetry";
import { Effect } from "effect";
import { traceAppApi } from "./appApi";
import { watchPageLoad } from "./gridTiming";
import { startPostHog, withPostHog } from "./posthog-client";
import { releaseProperties } from "./posthog-config";
import { appApiBase, devToolsOrigin } from "./public-env";

Effect.runFork(
  startPostHog(
    import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN,
    releaseProperties({
      commitSha: import.meta.env.VITE_PUBLIC_COMMIT_SHA,
      version: import.meta.env.VITE_PUBLIC_APP_VERSION,
    })
  )
);

configureAnalytics({
  capture: (event, properties) =>
    withPostHog((posthog) => posthog.capture(event, properties)),
});

configureClientTelemetry({
  captureException: (error, attributes) =>
    withPostHog((posthog) => posthog.captureException(error, attributes)),
});

// Traces go where analytics does: only when PostHog runs here. In
// `bun run dev` they also show in Effect DevTools.
const apiBase = appApiBase();
const exportTraces = Boolean(
  import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN && apiBase
);
// The first-grid-page timing (`gridTiming.ts`): an event always, and an
// OTLP metric where traces go.
Effect.runFork(
  watchPageLoad(
    exportTraces && apiBase
      ? { apiBase, version: import.meta.env.VITE_PUBLIC_APP_VERSION }
      : undefined
  )
);
const devTools = devToolsOrigin();
if (exportTraces || devTools) {
  traceAppApi(
    Effect.map(
      Effect.tryPromise(() => import("./clientTracing")),
      ({ webTracing }) =>
        webTracing({
          apiBase: exportTraces ? apiBase : null,
          devTools,
          version: import.meta.env.VITE_PUBLIC_APP_VERSION,
        })
    )
  );
}
