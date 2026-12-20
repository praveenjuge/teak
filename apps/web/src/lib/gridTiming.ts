/**
 * Time to the first grid page: how long after the browser started loading
 * the page a visitor first sees their cards (or the empty library). Sent once
 * per page load as `grid_first_page_shown`, next to PostHog's own web vitals
 * (`$web_vitals`: LCP, INP, CLS, FCP), so the dashboards can split it by
 * country and device the same way, and as the `teak.web.grid_first_page`
 * OTLP histogram (`gridMetrics.ts`, loaded only after the grid paints).
 *
 * It only counts a load that opened on the grid. A visit that started on
 * Settings and clicked over to the library would time the visitor, not the app.
 */
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { MOBILE_BREAKPOINT } from "@/hooks/useIsMobile";
import { fire } from "./scoped";

export type GridNavigation = "navigate" | "reload" | "back_forward" | "other";

/** Where the OTLP histogram goes: the API base, as for traces. */
export interface GridMetricsTarget {
  readonly apiBase: string;
  readonly version?: string;
}

interface LoadState {
  hidden: boolean;
  metrics: GridMetricsTarget | undefined;
  path: string;
  reported: boolean;
}

let load: LoadState | undefined;

/**
 * Starts watching this page load: the path it opened on, and whether it went
 * to the background before the grid showed (a hidden tab paints late, so its
 * time says nothing about speed). The client entry calls it before hydrating,
 * with `metrics` when this build exports telemetry.
 */
export const watchPageLoad = (metrics?: GridMetricsTarget): void => {
  if (load || typeof document === "undefined") {
    return;
  }
  const state: LoadState = {
    hidden: document.visibilityState === "hidden",
    metrics,
    path: window.location.pathname,
    reported: false,
  };
  load = state;
  const onHidden = () => {
    if (document.visibilityState === "hidden") {
      state.hidden = true;
      document.removeEventListener("visibilitychange", onHidden, true);
    }
  };
  document.addEventListener("visibilitychange", onHidden, true);
};

export const navigationKind = (type: string | undefined): GridNavigation =>
  type === "navigate" || type === "reload" || type === "back_forward"
    ? type
    : "other";

/** The grid a load opened on: a folder, a search, or a library view. */
export const gridView = (grid: {
  readonly inFolder: boolean;
  readonly searching: boolean;
  readonly view: string | undefined;
}): string => {
  if (grid.inFolder) {
    return "folder";
  }
  if (grid.searching) {
    return "search";
  }
  return grid.view ?? "all";
};

const navigationEntry = (): PerformanceNavigationTiming | undefined =>
  performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;

/** The app page's parts the Worker timed (server/serverTiming.ts). */
const SERVER_PARTS = [
  "auth",
  "session",
  "data",
  "loaders",
  "render",
  "app",
  "cfWorker",
] as const;

/**
 * The page's `Server-Timing` parts as event properties (`server_auth_ms`,
 * ..., `server_cfworker_ms` for Cloudflare's wall time), each rounded.
 */
export const serverTimingProps = (
  entries: readonly Pick<PerformanceServerTiming, "duration" | "name">[]
): Record<string, number> => {
  const props: Record<string, number> = {};
  for (const { duration, name } of entries) {
    if ((SERVER_PARTS as readonly string[]).includes(name)) {
      props[`server_${name.toLowerCase()}_ms`] = Math.round(duration);
    }
  }
  return props;
};

/**
 * Resolves after the browser paints the frame the grid was just committed
 * in: the next animation frame runs before that paint, and a task queued from
 * it runs after.
 */
const afterNextPaint = Effect.callback<number>((resume) => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const frame = window.requestAnimationFrame(() => {
    timeout = setTimeout(() => resume(Effect.succeed(performance.now())), 0);
  });
  return Effect.sync(() => {
    window.cancelAnimationFrame(frame);
    clearTimeout(timeout);
  });
});

/**
 * Reports the first grid page of this load, once. `view` is the library
 * view or "folder"; `cardCount` is how many cards the first page showed.
 */
export const reportFirstGridPage = (props: {
  readonly cardCount: number;
  readonly view: string;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const state = load;
    if (!state || state.reported) {
      return;
    }
    if (window.location.pathname !== state.path) {
      state.reported = true;
      return;
    }
    // Marked only once painted: a re-render that restarts this before the
    // paint (more cards arriving in the same frame) measures again.
    const shownAt = yield* afterNextPaint;
    state.reported = true;
    const entry = navigationEntry();
    const durationMs = Math.round(shownAt);
    performance.mark("teak:first-grid-page", { startTime: shownAt });
    captureEvent("grid_first_page_shown", {
      card_count: props.cardCount,
      duration_ms: durationMs,
      hidden: state.hidden,
      navigation: navigationKind(entry?.type),
      server_ms: entry ? Math.round(entry.responseStart) : null,
      // With Early Hints, responseStart is the 103's arrival; the page's
      // HTML has fully arrived at responseEnd.
      html_ms: entry ? Math.round(entry.responseEnd) : null,
      ...serverTimingProps(entry?.serverTiming ?? []),
      view: props.view,
    });
    const target = state.metrics;
    if (target && !state.hidden) {
      // Detached: the export outlives the grid if the visitor moves on.
      fire(
        Effect.tryPromise(() => import("./gridMetrics")).pipe(
          Effect.flatMap(({ sendGridFirstPage }) =>
            sendGridFirstPage({
              apiBase: target.apiBase,
              durationMs,
              labels: {
                device: window.matchMedia(
                  `(max-width: ${MOBILE_BREAKPOINT - 1}px)`
                ).matches
                  ? "mobile"
                  : "desktop",
                navigation: navigationKind(entry?.type),
                view: props.view,
              },
              ...(target.version ? { version: target.version } : {}),
            })
          )
        )
      );
    }
  });

/** For tests: forget this load. */
export const resetPageLoad = (): void => {
  load = undefined;
};
