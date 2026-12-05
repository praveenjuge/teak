import { env } from "./_generated/server";
import {
  DEFAULT_MINIMUM_APP_VERSIONS,
  type MinimumAppVersions,
  parseAppVersion,
} from "./shared/appVersions";
import { OAUTH_SURFACES } from "./shared/oauthSurfaces";
import { isWorkosIssuer, validateOAuthUrl } from "./shared/oauthUrl";
import { parseWorkosApiBase } from "./shared/workosApi";
import { WORKOS_CLIENT_ID } from "./shared/workosIds";
import {
  PRODUCTION_WORKOS_RESOURCES,
  type WorkosResources,
  workosResourcesFor,
} from "./shared/workosResources";

export const readIsDevDeployment = (): boolean =>
  env.TEAK_DEV_DEPLOYMENT === "true";

// A self-hosted deployment without Polar sets BILLING_DISABLED=true: every
// account gets Pro (no card limit), and checkout and the billing portal are
// refused. Subscriptions themselves stay as they are.
export const readBillingDisabled = (): boolean =>
  env.BILLING_DISABLED?.trim().toLowerCase() === "true";

/**
 * SIGNUPS_PAUSED=true stops new accounts: a new WorkOS user sees the
 * "sign-ups are paused" screen and gets no Teak account. Existing accounts
 * sign in as usual.
 */
export const readSignupsPaused = (): boolean =>
  env.SIGNUPS_PAUSED?.trim().toLowerCase() === "true";

/**
 * NEW_ACCOUNT_BACKEND=cloudflare once new accounts are born on teak-api, set
 * with teak-api's own `NEW_ACCOUNT_BACKEND` (apps/api-worker). Convex then
 * makes no new accounts: a WorkOS user it doesn't know signed up on teak-api,
 * and only a build too old to go through the edge proxy asks Convex, so it
 * gets "Update Teak" (`movedAccount.ts`). Unset, Convex makes them.
 */
export const readNewAccountsOnCloudflare = (): boolean =>
  env.NEW_ACCOUNT_BACKEND?.trim().toLowerCase() === "cloudflare";

/**
 * OLD_BUILDS_MUST_UPDATE=true tells every Teak 1.0.97 and older to update.
 * Those builds call Convex over its WebSocket and have no update screen of
 * their own; the web app and 1.0.98 and later call the app API over HTTP
 * (`appApiSessions.ts`). With it on, a signed-in session the app API has
 * never served answers "Update Teak", whichever backend its account is on.
 */
export const readOldBuildsMustUpdate = (): boolean =>
  env.OLD_BUILDS_MUST_UPDATE?.trim().toLowerCase() === "true";

const minimumAppVersionOr = (
  name: string,
  raw: string | undefined,
  fallback: string
): string => {
  const value = raw?.trim();
  if (!value) {
    return fallback;
  }
  if (parseAppVersion(value)) {
    return value;
  }
  console.error(
    `[env] ${name} is not a version like 1.0.97; using ${fallback}`
  );
  return fallback;
};

/**
 * The oldest Apple and Android app versions that may sync. Older apps show
 * an "Update Teak" screen. MINIMUM_APPLE_APP_VERSION and
 * MINIMUM_ANDROID_APP_VERSION raise them; a value that isn't a version is
 * ignored.
 */
export const readMinimumAppVersions = (): MinimumAppVersions => ({
  android: minimumAppVersionOr(
    "MINIMUM_ANDROID_APP_VERSION",
    env.MINIMUM_ANDROID_APP_VERSION,
    DEFAULT_MINIMUM_APP_VERSIONS.android
  ),
  apple: minimumAppVersionOr(
    "MINIMUM_APPLE_APP_VERSION",
    env.MINIMUM_APPLE_APP_VERSION,
    DEFAULT_MINIMUM_APP_VERSIONS.apple
  ),
});

/**
 * AI_PAUSED=true skips search relevance scoring. The Core Worker reads its own
 * AI_PAUSED for card processing; set both to pause every AI step.
 */
export const readAiPaused = (): boolean =>
  env.AI_PAUSED?.trim().toLowerCase() === "true";

/** Polar's API access, or null on a deployment without a token. */
export const readPolarAccess = (): {
  accessToken: string;
  server: "production" | "sandbox";
} | null =>
  env.POLAR_ACCESS_TOKEN
    ? {
        accessToken: env.POLAR_ACCESS_TOKEN,
        server: env.POLAR_SERVER === "production" ? "production" : "sandbox",
      }
    : null;

// WORKOS_API_KEY and WORKOS_CLIENT_ID aren't declared in convex.config.ts
// (auth.config.ts reads the client ID before any function runs), so they
// are read untyped, here only.

/** The WorkOS Management API key, when this deployment has one. */
export const readWorkosApiKey = (): string | undefined =>
  process.env.WORKOS_API_KEY || undefined;

/**
 * This deployment's AuthKit client ID; "" when unset, which no WorkOS
 * token's audience matches.
 */
export const readWorkosClientId = (): string =>
  process.env.WORKOS_CLIENT_ID ?? "";

/** WorkOS's API origin: api.workos.com, or a loopback emulator. */
export const readWorkosApiBase = (): URL =>
  parseWorkosApiBase(env.WORKOS_API_BASE_URL);

/** The WorkOS Connect client of each OAuth surface (CLI, Raycast, browsers). */
export const readWorkosConnectClients = () => {
  const configured = {
    cli: env.WORKOS_CONNECT_CLI_CLIENT_ID,
    raycast: env.WORKOS_CONNECT_RAYCAST_CLIENT_ID,
    chrome: env.WORKOS_CONNECT_CHROME_CLIENT_ID,
    firefox: env.WORKOS_CONNECT_FIREFOX_CLIENT_ID,
  };
  return Object.fromEntries(
    OAUTH_SURFACES.map((surface) => {
      const clientId = configured[surface];
      if (!(clientId && WORKOS_CLIENT_ID.test(clientId))) {
        throw new Error(
          `Missing or invalid WorkOS Connect client for ${surface}.`
        );
      }
      return [surface, clientId];
    })
  );
};

export const readWorkosConnectIssuer = (): string => {
  const value = env.WORKOS_AUTHKIT_DOMAIN;
  if (!value) {
    throw new Error("WORKOS_AUTHKIT_DOMAIN is required.");
  }
  if (!isWorkosIssuer(value)) {
    throw new Error(
      "WORKOS_AUTHKIT_DOMAIN must be an HTTPS origin without a port."
    );
  }
  return value;
};

export const findWorkosConnectIssuer = (): string | undefined => {
  try {
    return readWorkosConnectIssuer();
  } catch {
    return undefined;
  }
};

// This deployment's WorkOS token audiences. Unset keeps the production
// resources; the dev deployment sets its own convex.site origin so the MCP
// resource matches the URL clients connect to (RFC 9728).
export const readWorkosResources = (): WorkosResources => {
  const value = env.WORKOS_RESOURCE_ORIGIN;
  if (value === undefined) {
    return PRODUCTION_WORKOS_RESOURCES;
  }
  let origin: string | undefined;
  try {
    origin = validateOAuthUrl(value, true).origin;
  } catch {
    origin = undefined;
  }
  if (origin !== value) {
    throw new Error(
      "WORKOS_RESOURCE_ORIGIN must be an HTTPS (or loopback) origin without a path or trailing slash."
    );
  }
  return workosResourcesFor(value);
};

export const findWorkosResources = (): WorkosResources | undefined => {
  try {
    return readWorkosResources();
  } catch {
    return undefined;
  }
};
