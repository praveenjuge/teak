import { resolveTeakDevAppUrl } from "@teak/shared/devUrls";
import { appUrlOn, TEAK_APP_URL } from "@teak/shared/webRoutes";

export const APP_URL = import.meta.env.DEV
  ? appUrlOn(resolveTeakDevAppUrl(import.meta.env))
  : TEAK_APP_URL;
