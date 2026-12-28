import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";

/** Whether `pathname` is the web app's, not the site's. */
export const isAppPath = (pathname: string): boolean =>
  pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`);

/**
 * Where a request to the app's old address goes, or null for any other. A
 * Cloudflare rule redirects all of app.teakvault.com but a bare /app, which
 * its one wildcard can't match.
 */
export const oldAddressRedirect = (request: Request): Response | null => {
  const url = new URL(request.url);
  if (url.hostname !== "app.teakvault.com") {
    return null;
  }
  url.hostname = "teakvault.com";
  return new Response(null, {
    status: 308,
    headers: { "Cache-Control": "no-store", Location: url.toString() },
  });
};
