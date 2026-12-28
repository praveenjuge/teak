import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";

/**
 * The web app's old address. It moved to teakvault.com/app; every request
 * to the old host gets one 308 there, keeping its path (under /app) and
 * query.
 */
export const LEGACY_APP_HOST = "app.teakvault.com";
export const APP_ORIGIN = "https://teakvault.com";

/** Whether `pathname` is the web app's, not the site's. */
export const isAppPath = (pathname: string): boolean =>
  pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`);

/** `pathname` under /app, as it was before the move or already moved. */
export const appPathFor = (pathname: string): string =>
  isAppPath(pathname) ? pathname : `${APP_BASE_PATH}${pathname}`;

/** Where the old host sends `request`, or null to serve it here. */
export function legacyHostRedirect(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.hostname !== LEGACY_APP_HOST) {
    return null;
  }
  return new Response(null, {
    status: 308,
    headers: {
      Location: `${APP_ORIGIN}${appPathFor(url.pathname)}${url.search}`,
      "Cache-Control": "no-store",
    },
  });
}
