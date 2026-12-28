/**
 * Which Teak app a signed-in (AuthKit session) call comes from, so its new
 * cards are credited to it: `web`, `apple`, `android` or `share_intent`.
 * Calls with an API key or Connect token are credited by their credential.
 */
export const TEAK_CLIENT_HEADER = "Teak-Client";

export const TEAK_CLIENT_SOURCES = [
  "web",
  "apple",
  "android",
  "share_intent",
] as const;

export type TeakClientSource = (typeof TEAK_CLIENT_SOURCES)[number];

export const PUBLIC_API_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Idempotency-Key, X-Request-Id, Teak-Client, traceparent, tracestate, b3",
  "Access-Control-Expose-Headers":
    "X-Request-Id, Idempotency-Key, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After",
  "Access-Control-Max-Age": "86400",
};
