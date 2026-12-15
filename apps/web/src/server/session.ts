import { Result } from "effect";
import { serializeCookie } from "@/lib/cookie";
import { sessionHintCookies } from "@/lib/session-hint";
import { SHARE_ACTION_PATH } from "@/lib/share/sharedContent";
import { configureWorkos } from "./workos";

/**
 * The `Set-Cookie` headers that bring the readable session hint (the
 * request's `hint` cookie value) in line with the session, none when they
 * already agree. teakvault.com reads the hint to show "Open Teak".
 */
export function sessionHintHeaders(
  hint: string | undefined,
  origin: string,
  signedIn: boolean
): string[] {
  const hinted = hint === "1";
  return hinted === signedIn
    ? []
    : sessionHintCookies(origin, signedIn).map(serializeCookie);
}

export const signInUnavailable = () =>
  new Response(
    "Sign-in is temporarily unavailable. Please reload to try again.",
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );

// Routes that answer the same with or without a session, and that the share
// sheet may post to from outside a page. The manifest and the service worker
// are static files, so they never reach the Worker.
const PUBLIC_PATHS = new Set([SHARE_ACTION_PATH]);

/**
 * Checks sign-in is configured and that the request came to the app's own
 * origin, where its cookies and the WorkOS callback live. Returns the
 * response that refuses it, or null to go on.
 */
export function signInGuard(request: Request): Response | null {
  const url = new URL(request.url);
  // AuthKit's middleware runs on every path and checks its settings until
  // they pass, so public paths configure it too; only the rest need it.
  const config = Result.try(() => configureWorkos());
  if (Result.isFailure(config)) {
    return PUBLIC_PATHS.has(url.pathname) ? null : signInUnavailable();
  }
  const { origin } = config.success;
  if (PUBLIC_PATHS.has(url.pathname)) {
    return null;
  }
  if (url.origin !== origin) {
    return new Response("Invalid sign-in origin.", { status: 400 });
  }
  return null;
}
