import {
  POSTHOG_ASSETS_HOST,
  POSTHOG_INGEST_HOST,
  POSTHOG_UI_HOST,
} from "@teak/shared/telemetry/posthog";
import { scrubTelemetryValue } from "@teak/shared/telemetry/telemetry";
import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import type { CaptureResult, PostHogConfig } from "posthog-js/dist/module.slim";

export const POSTHOG_PROXY_PATH = `${APP_BASE_PATH}/ingest`;
const POSTHOG_ASSET_PATH_PREFIXES = ["/static/", "/array/"];

export const resolveAnalyticsProxyTarget = (url: URL): URL | null => {
  if (!url.pathname.startsWith(`${POSTHOG_PROXY_PATH}/`)) {
    return null;
  }
  const path = url.pathname.slice(POSTHOG_PROXY_PATH.length);
  const host = POSTHOG_ASSET_PATH_PREFIXES.some((prefix) =>
    path.startsWith(prefix)
  )
    ? POSTHOG_ASSETS_HOST
    : POSTHOG_INGEST_HOST;
  // Set the path on the host's URL rather than resolving it against the
  // host: `/app/ingest//other.host/x` would otherwise resolve to another origin.
  const target = new URL(host);
  target.pathname = path;
  target.search = url.search;
  return target.origin === new URL(host).origin ? target : null;
};

export { resolvePostHogToken } from "./analyticsGate";

export const releaseProperties = (build: {
  commitSha?: string;
  version?: string;
}): Record<string, string> => {
  const commitSha = build.commitSha?.trim().slice(0, 12);
  return {
    ...(build.version ? { $app_version: build.version } : {}),
    ...(commitSha ? { commit_sha: commitSha } : {}),
  };
};

interface ExceptionFrame {
  filename?: string;
}

interface ExceptionEntry {
  stacktrace?: { frames?: ExceptionFrame[] };
  type?: string;
  value?: string;
}

const INJECTED_FRAME_PREFIXES = [
  "app:///build/backendManager.js",
  "app:///inject-net.js",
  "app:///scripts/",
  "app:///userscript",
  "chrome-extension://",
  "moz-extension://",
  "safari-web-extension://",
];

const INJECTED_GLOBAL_PATTERN = /\bwindow\.videoSniffer\b/u;

// Browsers raise these without a stack: "Script error." hides a cross-origin
// script's real error, and the ResizeObserver loop warning is harmless.
const STACKLESS_BROWSER_NOISE =
  /^(?:Script error\.|ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?)$/u;

/**
 * What to report for a window `error` event, or null for browser noise.
 * PostHog gives a bare message a stack of its own, so `isNoiseException`
 * can't tell afterwards that the browser sent none.
 */
export const pageError = ({
  error,
  message,
}: Pick<ErrorEvent, "error" | "message">): unknown =>
  error ?? (STACKLESS_BROWSER_NOISE.test(message) ? null : message);

const REMOVE_CHILD_MESSAGE =
  "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.";

const framesOf = (entry: ExceptionEntry) => entry.stacktrace?.frames ?? [];

const isExtensionFrame = ({ filename }: ExceptionFrame) =>
  Boolean(
    filename &&
    INJECTED_FRAME_PREFIXES.some((prefix) => filename.startsWith(prefix))
  );

const isBundledFrame = ({ filename }: ExceptionFrame) =>
  Boolean(filename?.includes("/assets/"));

// Frames arrive before symbolication, so Effect UI's frames look like the
// app's own Vite chunks under /assets/. Teak code never calls removeChild
// (teak/no-remove-child in scripts/lint/plugin.ts), so this error comes from an extension
// editing the DOM Effect UI owns.
const isExternalDomMutation = (entry: ExceptionEntry) =>
  entry.type === "NotFoundError" &&
  entry.value === REMOVE_CHILD_MESSAGE &&
  framesOf(entry).length > 0 &&
  framesOf(entry).every(isBundledFrame);

export const isNoiseException = (entries: ExceptionEntry[]): boolean =>
  entries.some(
    (entry) =>
      framesOf(entry).some(isExtensionFrame) ||
      INJECTED_GLOBAL_PATTERN.test(entry.value ?? "") ||
      (framesOf(entry).length === 0 &&
        STACKLESS_BROWSER_NOISE.test(entry.value ?? "")) ||
      isExternalDomMutation(entry)
  );

// The library search lives in `?q=`, and text from the system share sheet
// rides in `?title=`, `?text=` and `?url=` (`SHARE_TEXT_FIELDS`) until the
// composer takes it. Analytics see that a search or share happened, never
// what it was: the SDK masks these in `$current_url` and replays, and
// `maskSearchText` covers the referrer properties the SDK leaves alone.
export const MASKED_URL_PARAMS = ["q", "title", "text", "url"];
const MASKED_SEARCH = "<MASKED>";
const URL_PROPERTIES = [
  "$current_url",
  "$initial_current_url",
  "$initial_referrer",
  "$prev_pageview_url",
  "$referrer",
];

const maskSearchParams = (value: unknown): unknown => {
  if (typeof value !== "string" || !value.includes("?")) {
    return value;
  }
  if (!URL.canParse(value)) {
    return value;
  }
  const url = new URL(value);
  const masked = MASKED_URL_PARAMS.filter((param) =>
    url.searchParams.has(param)
  );
  if (masked.length === 0) {
    return value;
  }
  for (const param of masked) {
    url.searchParams.set(param, MASKED_SEARCH);
  }
  return url.toString();
};

const maskUrlProperties = (
  properties: Record<string, unknown> | undefined
): Record<string, unknown> | undefined => {
  if (!properties) {
    return properties;
  }
  let changed: Record<string, unknown> | undefined;
  for (const key of URL_PROPERTIES) {
    const masked = maskSearchParams(properties[key]);
    if (masked !== properties[key]) {
      changed ??= { ...properties };
      changed[key] = masked;
    }
  }
  return changed ?? properties;
};

export const maskSearchText = (event: CaptureResult): CaptureResult => {
  const properties = maskUrlProperties(event.properties);
  const $set = maskUrlProperties(event.$set);
  const $set_once = maskUrlProperties(event.$set_once);
  if (
    properties === event.properties &&
    $set === event.$set &&
    $set_once === event.$set_once
  ) {
    return event;
  }
  return {
    ...event,
    properties: properties ?? event.properties,
    ...($set ? { $set } : {}),
    ...($set_once ? { $set_once } : {}),
  };
};

export const filterPostHogEvent = (
  captured: CaptureResult | null
): CaptureResult | null => {
  if (!captured) {
    return captured;
  }
  const event = maskSearchText(captured);
  if (event.event !== "$exception") {
    return event;
  }
  const entries = event.properties.$exception_list;
  if (!Array.isArray(entries)) {
    return event;
  }
  if (isNoiseException(entries as ExceptionEntry[])) {
    return null;
  }
  return {
    ...event,
    properties: {
      ...event.properties,
      $exception_list: scrubTelemetryValue(entries),
    },
  };
};

/**
 * PostHog's feedback tab hangs from the middle of the right edge, right under
 * an open card's Next button. This hangs it near the bottom instead, clear of
 * that button. Only the right-edge tab has `right` in its inline style, so
 * the other tab positions are left alone. Below the phone breakpoint
 * (`MOBILE_BREAKPOINT` in `hooks/useIsMobile.ts`) cards and an open card's
 * reader fill the width, so the tab would cover their text wherever it
 * hangs: it's hidden there, and feedback goes through Settings' footer.
 */
export const FEEDBACK_TAB_CSS =
  '.ph-survey-widget-tab[style*="right"]{top:calc(100% - 11rem)!important}@media (max-width:767px){.ph-survey-widget-tab{display:none!important}}';

export const lowerFeedbackTab = (style: HTMLStyleElement): HTMLStyleElement => {
  style.append(FEEDBACK_TAB_CSS);
  return style;
};

export const buildPostHogOptions = (): Partial<PostHogConfig> => ({
  api_host: POSTHOG_PROXY_PATH,
  autocapture: false,
  before_send: filterPostHogEvent,
  capture_dead_clicks: false,
  capture_exceptions: true,
  capture_heatmaps: false,
  capture_pageview: "history_change",
  capture_performance: { network_timing: false, web_vitals: true },
  custom_personal_data_properties: MASKED_URL_PARAMS,
  defaults: "2026-08-30",
  // Their scripts are larger than the SDK, so `posthog-client.ts` turns both
  // on once someone uses the page.
  disable_session_recording: true,
  disable_surveys: true,
  // Unset, the project's remote setting decides; pinned off like
  // `recordHeaders` so a settings toggle can't put console output in replays.
  enable_recording_console_log: false,
  mask_personal_data_properties: true,
  person_profiles: "identified_only",
  persistence: "localStorage+cookie",
  prepare_external_dependency_stylesheet: lowerFeedbackTab,
  session_recording: {
    blockSelector: "img, picture, video, audio, canvas, iframe",
    captureJsonLd: false,
    maskAllInputs: true,
    maskTextSelector: "*",
    recordBody: false,
    recordHeaders: false,
  },
  ui_host: POSTHOG_UI_HOST,
});
