import { cutText } from "@teak/shared/text/cutText";
import {
  SIGNUP_METHODS,
  type SignupMethod,
  signupMethodFromWorkos,
} from "@teak/shared/telemetry/analytics";
import { scrubTelemetryString } from "@teak/shared/telemetry/telemetry";

// WorkOS's failed sign-in events, read by the backend's hourly cron
// (apps/backend/src/backend/background/sweeps.ts).

/**
 * WorkOS's failed sign-in events. A failure at the identity provider, such as
 * Apple's response WorkOS can't read, ends on WorkOS's hosted page and never
 * reaches Teak, so WorkOS's event log is the only place every failure shows.
 */
export const WORKOS_FAILED_EVENTS = [
  "authentication.oauth_failed",
  "authentication.password_failed",
  "authentication.magic_auth_failed",
  "authentication.sso_failed",
].join(",");

export const WORKOS_EVENTS_PAGE_LIMIT = 100;
export const WORKOS_EVENTS_MAX_PAGES = 20;
const MAX_MESSAGE_LENGTH = 120;

export type DeviceOs =
  "ios" | "android" | "macos" | "windows" | "linux" | "other" | "none";

export interface AuthFailure {
  createdAt: string;
  /** WorkOS's code, such as `oauth_failed`. */
  errorCode: string;
  /** WorkOS's message, scrubbed of addresses and secrets. */
  errorMessage: string;
  eventId: string;
  method: SignupMethod;
  /** From the browser's user agent; `none` when WorkOS saw no browser. */
  os: DeviceOs;
}

export const deviceOs = (userAgent: unknown): DeviceOs => {
  if (typeof userAgent !== "string" || !userAgent) {
    return "none";
  }
  if (/iPhone|iPad|iPod/u.test(userAgent)) {
    return "ios";
  }
  if (/Android/u.test(userAgent)) {
    return "android";
  }
  if (/Macintosh|Mac OS X/u.test(userAgent)) {
    return "macos";
  }
  if (/Windows/u.test(userAgent)) {
    return "windows";
  }
  if (/Linux|CrOS/u.test(userAgent)) {
    return "linux";
  }
  return "other";
};

const failureMethod = (type: unknown, provider: unknown): SignupMethod => {
  if (typeof provider === "string" && provider) {
    return signupMethodFromWorkos(provider) ?? "other";
  }
  return SIGNUP_METHODS.find((method) => method === type) ?? "other";
};

export const parseWorkosAuthFailure = (value: unknown): AuthFailure | null => {
  const event = value as {
    created_at?: unknown;
    data?: {
      error?: { code?: unknown; message?: unknown };
      provider?: unknown;
      type?: unknown;
      user_agent?: unknown;
    };
    id?: unknown;
  } | null;
  if (typeof event?.id !== "string" || typeof event.created_at !== "string") {
    return null;
  }
  const error = event.data?.error;
  return {
    eventId: event.id,
    createdAt: event.created_at,
    method: failureMethod(event.data?.type, event.data?.provider),
    errorCode: typeof error?.code === "string" ? error.code : "unknown",
    errorMessage:
      typeof error?.message === "string"
        ? cutText(scrubTelemetryString(error.message), MAX_MESSAGE_LENGTH)
        : "",
    os: deviceOs(event.data?.user_agent),
  };
};
