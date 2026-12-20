import {
  AnalyticsExtensions,
  ErrorTrackingExtensions,
  SessionReplayExtensions,
  SurveysExtensions,
} from "posthog-js/dist/extension-bundles";

/**
 * PostHog's slim build with only what Teak uses: page views on route
 * changes, web vitals, error tracking, session replay and surveys (the
 * feedback tab). Autocapture, heatmaps, dead clicks, the toolbar, product
 * tours, experiments, site apps, logs and the rest stay out of the bundle.
 * Import PostHog only through here: a second entry point would bundle a
 * second copy.
 */
export const TEAK_POSTHOG_EXTENSIONS = {
  ...ErrorTrackingExtensions,
  ...SessionReplayExtensions,
  ...SurveysExtensions,
  historyAutocapture: AnalyticsExtensions.historyAutocapture,
  webVitalsAutocapture: AnalyticsExtensions.webVitalsAutocapture,
};

export { default } from "posthog-js/dist/module.slim";
