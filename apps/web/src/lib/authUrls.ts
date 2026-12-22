import {
  APP_BASE_PATH,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
} from "@teak/shared/webRoutes";

export const SIGN_IN_ROUTES: ReadonlySet<string> = new Set([
  SIGN_IN_PATH,
  SIGN_UP_PATH,
]);

/** Where a page in the browser reads its session (`server/workerRoutes.ts`). */
export const SESSION_PATH = `${APP_BASE_PATH}/session`;

/** Where signing out ends the session. */
export const SIGN_OUT_PATH = `${APP_BASE_PATH}/session/sign-out`;

/** Where a page gets a new access token (`server/sessionToken.ts`). */
export const SESSION_TOKEN_PATH = `${APP_BASE_PATH}/session/token`;

export const NEXT_PARAM = "next";

/**
 * Ask for AuthKit even with a session: `reauth` after a failed callback (it
 * also asks for credentials again), `renew` when the app rejected a session
 * the server still holds, so AuthKit can issue a fresh one.
 */
export const REAUTH_PARAM = "reauth";
export const RENEW_PARAM = "renew";

export interface SignInOptions {
  next?: string;
  reauth?: boolean;
  renew?: boolean;
}

const signInSearch = ({ next, reauth, renew }: SignInOptions) => {
  const params = new URLSearchParams();
  if (reauth) {
    params.set(REAUTH_PARAM, "1");
  }
  if (renew) {
    params.set(RENEW_PARAM, "1");
  }
  if (next !== undefined) {
    params.set(NEXT_PARAM, next);
  }
  const search = params.toString();
  return search ? `?${search}` : "";
};

/**
 * The sign-in page's full path, /app included, for a page load. `next` is
 * a path inside the app, as the router names it (no /app).
 */
export const signInPath = (options: SignInOptions = {}): string =>
  `${APP_BASE_PATH}${SIGN_IN_PATH}${signInSearch(options)}`;

/** Where a sign-in returns: `next`, a path inside the app, under /app. */
export const appReturnPath = (next: string | null): string =>
  `${APP_BASE_PATH}${next ?? "/"}`;

/** `pathname` inside the app: `/app/sign-in` is `/sign-in`. */
export const appRelativePath = (pathname: string): string => {
  if (pathname === APP_BASE_PATH) {
    return "/";
  }
  return pathname.startsWith(`${APP_BASE_PATH}/`)
    ? pathname.slice(APP_BASE_PATH.length)
    : pathname;
};

export const signInUrl = (origin: string, options: SignInOptions = {}): URL =>
  new URL(signInPath(options), origin);
