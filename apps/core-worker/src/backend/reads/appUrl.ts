import { isLocalDevelopmentHostname } from "@teak/shared/localHosts";
import { Result } from "effect";
import type { ReadEnv } from "./context";

// The web app links in answers point at: the dev app on a local request
// or a development deployment, a self-hosted deployment's own app, else
// Teak's.

const APP_PROD_URL = "https://app.teakvault.com";
const DEFAULT_TEAK_DEV_APP_URL = "http://localhost:3000";

const isTeakHost = (hostname: string) =>
  hostname === "teakvault.com" || hostname.endsWith(".teakvault.com");

/** `resolveTeakDevAppUrl` (devUrls.ts): the dev app's origin, no slash. */
const devAppUrl = (configured: string | undefined): string => {
  const url = new URL(configured?.trim() || DEFAULT_TEAK_DEV_APP_URL);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

/** `readSelfHostedAppUrl`: a self-hosted deployment's web app. */
const selfHostedAppUrl = (raw: string | undefined): string | undefined => {
  const value = raw?.trim();
  if (!value) {
    return;
  }
  const urlResult = Result.try(() => new URL(value));
  if (Result.isFailure(urlResult)) {
    // A SITE_URL that isn't a URL names no app.
    return;
  }
  const url: URL = urlResult.success;
  return (url.protocol === "https:" || url.protocol === "http:") &&
    !isTeakHost(url.hostname)
    ? url.origin
    : undefined;
};

/** `getAppBaseUrl`: the web app links in answers point at. */
export const appBaseUrl = (env: ReadEnv, requestUrl: string): string => {
  const { hostname } = new URL(requestUrl);
  if (
    isLocalDevelopmentHostname(hostname) ||
    env.TEAK_DEV_DEPLOYMENT === "true"
  ) {
    return devAppUrl(env.TEAK_DEV_APP_URL);
  }
  return selfHostedAppUrl(env.SITE_URL) ?? APP_PROD_URL;
};
