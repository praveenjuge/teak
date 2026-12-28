import { scrubTelemetryString, scrubTelemetryValue } from "./telemetry";
import { platformValue } from "../utils/platformValue";

export const POSTHOG_INGEST_HOST = "https://us.i.posthog.com";
export const POSTHOG_ASSETS_HOST = "https://us-assets.i.posthog.com";
export const POSTHOG_UI_HOST = "https://us.posthog.com";
export const POSTHOG_PROJECT_ID = "660923";

// The PostHog project the deployment's personal API keys act on: the
// deployment's POSTHOG_PROJECT_ID, or Teak's own project when it's unset.
// A self-hosted deployment reporting to its own project sets it, so account
// deletion and the admin console's queries reach that project.
export const posthogProjectId = (configured: string | undefined): string =>
  configured?.trim() || POSTHOG_PROJECT_ID;
export const BACKEND_POSTHOG_LIB = "teak-backend";

const MAX_FRAMES = 50;
const MAX_CAUSES = 3;
export type PostHogProperties = Record<string, unknown>;

export interface PostHogEvent {
  distinct_id: string;
  event: string;
  properties: PostHogProperties;
  timestamp: string;
  uuid?: string;
}

export interface PostHogCaptureInput {
  distinctId?: string;
  event: string;
  properties?: PostHogProperties;
  set?: PostHogProperties;
  timestamp?: string;
  /** Lets PostHog drop a repeat of the same event. */
  uuid?: string;
}

export interface PostHogExceptionInput {
  distinctId?: string;
  handled?: boolean;
  properties?: PostHogProperties;
}

/**
 * Where a stack trace comes from. PostHog refuses to file an exception whose
 * frames name a platform it doesn't know, so only ones it accepts are here;
 * Workers report as Node.
 */
export type StackPlatform = "node:javascript" | "web:javascript";

interface StackFrame {
  colno?: number;
  filename?: string;
  function: string;
  in_app: boolean;
  lineno?: number;
  platform: StackPlatform;
}

const MAX_FRAME_LINE_LENGTH = 2000;

const splitLocation = (
  location: string
): { colno: number; filename: string; lineno: number } | null => {
  const colAt = location.lastIndexOf(":");
  const lineAt = colAt > 0 ? location.lastIndexOf(":", colAt - 1) : -1;
  if (lineAt <= 0) {
    return null;
  }
  const lineno = Number(location.slice(lineAt + 1, colAt));
  const colno = Number(location.slice(colAt + 1));
  if (!(Number.isInteger(lineno) && Number.isInteger(colno))) {
    return null;
  }
  return { colno, filename: location.slice(0, lineAt), lineno };
};

// V8 ("at fn (file:1:2)" or "at file:1:2") and JavaScriptCore/SpiderMonkey
// ("fn@file:1:2") stack lines.
const parseFrameLine = (
  rawLine: string
): { colno: number; filename: string; fn: string; lineno: number } | null => {
  const line = rawLine.trim();
  if (line.length > MAX_FRAME_LINE_LENGTH) {
    return null;
  }
  let fn = "";
  let location: string;
  if (line.startsWith("at ")) {
    const body = line.slice(3);
    const open = body.lastIndexOf(" (");
    if (open !== -1 && body.endsWith(")")) {
      fn = body.slice(0, open);
      location = body.slice(open + 2, -1);
    } else {
      location = body;
    }
  } else {
    const at = line.indexOf("@");
    if (at === -1) {
      return null;
    }
    fn = line.slice(0, at);
    location = line.slice(at + 1);
  }
  const parsed = splitLocation(location);
  return parsed ? { ...parsed, fn: fn.trim() } : null;
};

const isLibraryFile = (file: string) =>
  file.includes("node_modules") ||
  file.startsWith("node:") ||
  file === "native";

export const parseStackFrames = (
  stack: string | undefined,
  platform: StackPlatform
): StackFrame[] => {
  if (!stack) {
    return [];
  }
  const frames: StackFrame[] = [];
  for (const line of stack.split("\n")) {
    const frame = parseFrameLine(line);
    if (!frame) {
      continue;
    }
    const file = scrubTelemetryString(frame.filename);
    frames.push({
      colno: frame.colno,
      filename: file,
      function: frame.fn || "?",
      in_app: !isLibraryFile(file),
      lineno: frame.lineno,
      platform,
    });
    if (frames.length >= MAX_FRAMES) {
      break;
    }
  }
  // PostHog, like Sentry, lists the crashing frame last.
  return frames.reverse();
};

const describeError = (
  error: unknown
): { stack?: string; type: string; value: string } => {
  if (error instanceof Error) {
    return {
      stack: error.stack,
      type: error.name || "Error",
      value: error.message,
    };
  }
  if (typeof error === "string") {
    return { type: "Error", value: error };
  }
  const json = platformValue(() => JSON.stringify(error));
  return { type: "Error", value: json ?? String(error) };
};

export const buildExceptionProperties = (
  error: unknown,
  options: {
    handled?: boolean;
    platform: StackPlatform;
    properties?: PostHogProperties;
  }
): PostHogProperties => {
  const exceptions: PostHogProperties[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth <= MAX_CAUSES; depth++) {
    const { stack, type, value } = describeError(current);
    const frames = parseStackFrames(stack, options.platform);
    exceptions.push({
      mechanism: {
        handled: options.handled ?? true,
        synthetic: !(current instanceof Error),
        type: depth === 0 ? "generic" : "chained",
      },
      type,
      value: scrubTelemetryString(value),
      ...(frames.length > 0 ? { stacktrace: { frames, type: "raw" } } : {}),
    });
    current =
      current instanceof Error
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return {
    ...(scrubTelemetryValue(options.properties ?? {}) as PostHogProperties),
    $exception_level: "error",
    $exception_list: exceptions,
  };
};
