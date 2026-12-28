import { resolveTeakDevAppUrl } from "@teak/shared/web/devUrls";
import { appUrlOn, TEAK_APP_URL } from "@teak/shared/web/webRoutes";

export const APP_URL = import.meta.env.DEV
  ? appUrlOn(resolveTeakDevAppUrl(import.meta.env))
  : TEAK_APP_URL;
