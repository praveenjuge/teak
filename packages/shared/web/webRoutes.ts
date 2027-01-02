/**
 * The web app's paths and URL params that other surfaces link to: the public
 * API's `appUrl` and `settingsUrl`, the extension, the docs site. Released
 * apps and published links depend on them, so a value here never changes.
 * Raycast and the Apple app can't import this and keep their own copies.
 */

/**
 * Where the web app lives on its origin: teakvault.com/app, and /app on a
 * local or self-hosted web origin. Every path below is relative to it.
 */
export const APP_BASE_PATH = "/app";

/** The production web app. app.teakvault.com redirects here. */
export const TEAK_APP_URL = `https://teakvault.com${APP_BASE_PATH}`;

const withoutTrailingSlashes = (url: string): string => {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") {
    end -= 1;
  }
  return url.slice(0, end);
};

/** The web app's URL on `origin`, such as `http://localhost:3000/app`. */
export const appUrlOn = (origin: string): string =>
  `${withoutTrailingSlashes(origin)}${APP_BASE_PATH}`;

export const CARD_PARAM = "card";

export const TAGS_PATH = "/tags";

export const SETTINGS_PATHS = {
  account: "/settings",
  plan: "/settings/plan",
  appearance: "/settings/appearance",
  integrations: "/settings/integrations",
  security: "/settings/security",
  data: "/settings/data",
} as const;

export type SettingsSectionId = keyof typeof SETTINGS_PATHS;

export const SIGN_IN_PATH = "/sign-in";
export const SIGN_UP_PATH = "/sign-up";

/** A page of the web app at `base` (the app's URL, such as TEAK_APP_URL). */
export const appPageUrl = (base: string, path: string): string =>
  `${withoutTrailingSlashes(base)}${path}`;

export const cardAppUrl = (base: string, cardId: string): string => {
  const url = new URL(base);
  // The library is the app's root page: https://teakvault.com/app/?card=ID.
  if (!url.pathname.endsWith("/")) {
    url.pathname = `${url.pathname}/`;
  }
  url.searchParams.set(CARD_PARAM, cardId);
  return url.toString();
};
