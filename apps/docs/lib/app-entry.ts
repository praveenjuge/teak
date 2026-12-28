import { SESSION_HINT_COOKIE } from "@teak/shared/account/sessionHint";
import {
  APP_BASE_PATH,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
} from "@teak/shared/web/webRoutes";

// The app shares the site's origin (teakvault.com/app), so links stay
// relative.
export const WEB_APP_URL = APP_BASE_PATH;
// Link straight to the routes that start AuthKit: `/login` and `/register`
// only redirect to these.
export const SIGN_IN_URL = `${WEB_APP_URL}${SIGN_IN_PATH}`;
export const SIGN_UP_URL = `${WEB_APP_URL}${SIGN_UP_PATH}`;

// The app is on this site's own origin, so only the sign-in hosts need a
// connection opened ahead of the click.
export const SIGN_IN_ORIGINS = [
  "https://api.workos.com",
  "https://teak.authkit.app",
];

/**
 * Runs just before the site header (components/Header.astro), so a signed-in
 * visitor never sees Login and Register flash before "Open Teak". The app
 * keeps the cookie on teakvault.com; it is a hint only, and a stale one costs
 * one redirect.
 *
 * - Marks <html data-signed-in> for the header's own CSS, which hides
 *   `[data-signed-out-only]` or `[data-signed-in-only]`.
 * - Points sign-up and sign-in links (`a[data-app-entry]`) at the app itself,
 *   or at the page a link names in `data-signed-in-href`.
 * - Does both again after Blume's client-side navigation (Astro's
 *   ClientRouter), which replaces <html>'s attributes with the next page's.
 * - Opens connections to the sign-in hosts when a pointer or focus reaches
 *   one of those links, so the click doesn't wait on DNS and TLS.
 */
export function appEntryScript(
  signedInUrl = `${WEB_APP_URL}/`,
  origins = SIGN_IN_ORIGINS
) {
  return `(() => {
  if (document.teakAppEntry) {
    return;
  }
  document.teakAppEntry = true;
  const isSignedIn = () =>
    document.cookie
      .split(";")
      .some((pair) => pair.trim() === ${JSON.stringify(`${SESSION_HINT_COOKIE}=1`)});
  const pointLinks = () => {
    for (const link of document.querySelectorAll("a[data-app-entry]")) {
      link.href = link.dataset?.signedInHref || ${JSON.stringify(signedInUrl)};
    }
  };
  const signedIn = isSignedIn();
  if (signedIn) {
    document.documentElement.dataset.signedIn = "";
    document.addEventListener("DOMContentLoaded", pointLinks);
  }
  document.addEventListener("astro:after-swap", () => {
    if (isSignedIn()) {
      document.documentElement.dataset.signedIn = "";
      pointLinks();
    }
  });
  const origins = signedIn ? [] : ${JSON.stringify(origins)};
  let warmed = false;
  const warm = (event) => {
    if (warmed || !event.target.closest?.("a[data-app-entry]")) {
      return;
    }
    warmed = true;
    for (const origin of origins) {
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = new URL(origin).origin;
      document.head.append(link);
    }
  };
  document.addEventListener("pointerover", warm, { passive: true });
  document.addEventListener("focusin", warm);
})();`;
}

/**
 * Speculation Rules for the links into the library: once a pointer rests on
 * "Open Teak" (or a link `appEntryScript` points at the app) Chrome
 * prerenders the signed-in library, so the click shows a page that is
 * already drawn. Only the app's own start page qualifies: signed-out links
 * go to `/app/sign-in` and `/app/sign-up`, which start a sign-in and must
 * not run ahead of a click. Links that open a new tab get their own rule
 * with `target_hint`, which Chrome needs to prerender into one.
 */
export function appSpeculationRules(appUrl = `${WEB_APP_URL}/`) {
  const toApp = { href_matches: appUrl };
  const newTab = { selector_matches: "[target=_blank]" };
  return JSON.stringify({
    prerender: [
      {
        eagerness: "moderate",
        where: { and: [toApp, { not: newTab }] },
      },
      {
        eagerness: "moderate",
        target_hint: "_blank",
        where: { and: [toApp, newTab] },
      },
    ],
  });
}
