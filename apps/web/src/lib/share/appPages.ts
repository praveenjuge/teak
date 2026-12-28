import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";

// What the service worker (shareWorker.ts) and the app (lib/savedPage.ts)
// agree on for the library pages the browser keeps. Its own module, so a page
// imports these without the worker's source.

/** Cache Storage for whole library pages, without their access token. */
export const APP_PAGES_CACHE = "teak-app-pages-v1";
/** The most pages it keeps; the oldest go first. */
export const APP_PAGES_LIMIT = 8;
/** Under the 7 days that a page's signed file links last. */
export const APP_PAGES_MAX_AGE_MS = 6 * 24 * 60 * 60_000;
/** The pages it keeps: the library, its Favorites and Archive, and folders. */
export const APP_PAGE_PATH = new RegExp(
  `^${APP_BASE_PATH}(/|/favorites|/archive|/f/[^/]+)?$`
);
/** Where a session begins, so nothing kept before it may show after. */
export const APP_SESSION_PATH = new RegExp(
  `^${APP_BASE_PATH}/(sign-in|sign-up|callback)$`
);
/** Asks for the server's answer to the page load that a kept page covered. */
export const FRESH_PAGE_HEADER = "x-teak-fresh-page";
/** The fresh page is a redirect: the session is over, or someone else's. */
export const PAGE_GONE_STATUS = 204;
/** What the app posts to the worker: keep this page again, it has changed. */
export const KEEP_PAGE_MESSAGE = "teak:keep-page";
/** What the app posts to the worker when the person signs out. */
export const FORGET_PAGES_MESSAGE = "teak:forget-pages";
/** The script tag with the page's access token, which a kept page lacks. */
export const TOKEN_SCRIPT = '<script type="application/json" id="token">';
