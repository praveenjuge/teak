import { APP_BASE_PATH } from "@teak/shared/webRoutes";

/**
 * The web app's old address. It moved to teakvault.com/app; the old host
 * still reaches this Worker so that nothing is lost on the way:
 *
 * - A visitor without a session goes straight to teakvault.com/app (308).
 * - A signed-in visitor gets the app on the old host, under /app, until the
 *   offline saves this browser keeps for that origin (IndexedDB, per origin)
 *   have synced; then the page moves to teakvault.com/app (`LegacyHostHandoff`).
 */
export const LEGACY_APP_HOST = "app.teakvault.com";
export const LEGACY_APP_ORIGIN = `https://${LEGACY_APP_HOST}`;
export const APP_ORIGIN = "https://teakvault.com";

/** AuthKit's session cookie. */
const SESSION_COOKIE = /(?:^|;\s*)wos-session=/;

/** Whether `pathname` is the web app's, not the site's. */
export const isAppPath = (pathname: string): boolean =>
  pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`);

/** `pathname` under /app, as it was before the move or already moved. */
export const appPathFor = (pathname: string): string =>
  isAppPath(pathname) ? pathname : `${APP_BASE_PATH}${pathname}`;

/** Where the old host sends `request`, or null to serve it there. */
export function legacyHostRedirect(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.hostname !== LEGACY_APP_HOST) {
    return null;
  }
  const path = `${appPathFor(url.pathname)}${url.search}`;
  const signedIn = SESSION_COOKIE.test(request.headers.get("cookie") ?? "");
  if (!signedIn) {
    return redirect(`${APP_ORIGIN}${path}`);
  }
  return isAppPath(url.pathname) ? null : redirect(`${url.origin}${path}`);
}

const redirect = (location: string) =>
  new Response(null, {
    status: 308,
    headers: { Location: location, "Cache-Control": "no-store" },
  });

/** The `localStorage` keys that mark offline saves not yet synced. */
export const UNSENT_KEY_PREFIX = "teak.sync.unsent.";

/** Whether this browser holds offline saves for this origin not yet synced. */
export function hasUnsentOfflineSaves(storage: Storage): boolean {
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(UNSENT_KEY_PREFIX) && storage.getItem(key) === "1") {
      return true;
    }
  }
  return false;
}
