import {
  SESSION_HINT_COOKIE,
  SESSION_HINT_MAX_AGE_SECONDS,
  sessionHintDomain,
} from "@teak/shared/account/sessionHint";
import type { CookieInit } from "./cookie";

const hintCookie = (
  protocol: string,
  signedIn: boolean,
  domain: string | undefined
): CookieInit => ({
  name: SESSION_HINT_COOKIE,
  value: signedIn ? "1" : "",
  path: "/",
  sameSite: "lax",
  secure: protocol === "https:",
  maxAge: signedIn ? SESSION_HINT_MAX_AGE_SECONDS : 0,
  ...(domain ? { domain } : {}),
});

// A dotted name that isn't an IP address can carry a Domain attribute.
const takesDomain = (hostname: string): boolean =>
  hostname.includes(".") && !/^[\d.]+$|:/.test(hostname);

// Readable from script on purpose: teakvault.com reads it to show "Open Teak".
// It is a hint, not a credential (packages/shared/account/sessionHint.ts).
export function sessionHintCookie(
  origin: string,
  signedIn: boolean
): CookieInit {
  const { hostname, protocol } = new URL(origin);
  return hintCookie(protocol, signedIn, sessionHintDomain(hostname));
}

/**
 * The cookies that bring the hint in line with the session. Signing out
 * clears both copies a browser may hold: the one set without a Domain on
 * this host, and the one shared with the parent domain (app.teakvault.com
 * set `Domain=teakvault.com` before the app moved to teakvault.com/app).
 * A browser keeps those two as separate cookies, so clearing one leaves
 * the other showing "Open Teak".
 */
export function sessionHintCookies(
  origin: string,
  signedIn: boolean
): CookieInit[] {
  if (signedIn) {
    return [sessionHintCookie(origin, true)];
  }
  const { hostname, protocol } = new URL(origin);
  const shared =
    sessionHintDomain(hostname) ??
    (takesDomain(hostname) ? hostname : undefined);
  return [
    hintCookie(protocol, false, undefined),
    ...(shared ? [hintCookie(protocol, false, shared)] : []),
  ];
}
