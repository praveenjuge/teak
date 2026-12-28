import { isLocalDevelopmentHostname } from "@teak/shared/web/localHosts";
import { appUrlOn, TEAK_APP_URL } from "@teak/shared/web/webRoutes";
import { Result } from "effect";
import type { ReadEnv } from "./context";

const DEFAULT_TEAK_DEV_APP_ORIGIN = "http://localhost:3000";

const isTeakHost = (hostname: string) =>
  hostname === "teakvault.com" || hostname.endsWith(".teakvault.com");

const devAppUrl = (configured: string | undefined): string =>
  appUrlOn(new URL(configured?.trim() || DEFAULT_TEAK_DEV_APP_ORIGIN).origin);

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
    ? appUrlOn(url.origin)
    : undefined;
};

export type AppUrlEnv = Pick<
  ReadEnv,
  "SITE_URL" | "TEAK_DEV_APP_URL" | "TEAK_DEV_DEPLOYMENT"
>;

export const appBaseUrl = (env: AppUrlEnv, requestUrl: string): string => {
  const { hostname } = new URL(requestUrl);
  if (
    isLocalDevelopmentHostname(hostname) ||
    env.TEAK_DEV_DEPLOYMENT === "true"
  ) {
    return devAppUrl(env.TEAK_DEV_APP_URL);
  }
  return selfHostedAppUrl(env.SITE_URL) ?? TEAK_APP_URL;
};
