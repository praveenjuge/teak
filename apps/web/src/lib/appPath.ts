import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";

/** Whether `pathname` is the web app's, not the site's. */
export const isAppPath = (pathname: string): boolean =>
  pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`);
