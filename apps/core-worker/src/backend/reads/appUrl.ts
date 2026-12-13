import { isLocalDevelopmentHostname } from "@teak/shared/localHosts";
import { Result } from "effect";
import type { ReadEnv } from "./context";

const APP_PROD_URL = "https://app.teakvault.com";
const DEFAULT_TEAK_DEV_APP_URL = "http://localhost:3000";

const isTeakHost = (hostname: string) =>
  hostname === "teakvault.com" || hostname.endsWith(".teakvault.com");

const devAppUrl = (configured: string | undefined): string => {
  const url = new URL(configured?.trim() || DEFAULT_TEAK_DEV_APP_URL);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

const selfHostedAppUrl = (raw: string | undefined): string | undefined => {
  const value = raw?.trim();
  if (!value) {
    return;
  }
  const urlResult = Result.try(() => new URL(value));
  if (Result.isFailure(urlResult)) {
    return;
  }
  const url: URL = urlResult.success;
  return (url.protocol === "https:" || url.protocol === "http:") &&
    !isTeakHost(url.hostname)
    ? url.origin
    : undefined;
};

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
