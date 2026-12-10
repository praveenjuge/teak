import type { CoreOps } from "./background/core";

export type Env = Omit<
  Cloudflare.Env,
  | "CORE"
  | "INVALID_AUTH_LIMITER"
  | "SWEEPS"
  | "VAULT_BACKUPS"
  | "WORKOS_CLIENT_ID"
> & {
  SWEEPS?: Queue<unknown>;
  VAULT_BACKUPS?: R2Bucket;
  INVALID_AUTH_LIMITER?: RateLimit;
  CORE?: CoreOps;
  POSTHOG_PROJECT_TOKEN?: string;
  WORKOS_CLIENT_ID: string;
  WORKOS_API_BASE_URL?: string;
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
  APP_STORE_CONNECT_WEBHOOK_SECRET?: string;
  GITHUB_RELEASE_DISPATCH_TOKEN?: string;
  WORKOS_API_KEY?: string;
  TEAK_API_ADMIN_TOKEN?: string;
  FILES_BASE?: string;
  FILES_SIGNING_SECRET?: string;
  AI_PAUSED?: string;
  BILLING_DISABLED?: string;
  INBOUND_EMAIL_DOMAIN?: string;
  MINIMUM_ANDROID_APP_VERSION?: string;
  MINIMUM_APPLE_APP_VERSION?: string;
  POSTHOG_INTERNAL_ACCOUNTS?: string;
  R2_KEY_PREFIX?: string;
  SIGNUPS_PAUSED?: string;
  SITE_URL?: string;
  TEAK_DEV_DEPLOYMENT?: string;
  TEAK_DEV_APP_URL?: string;
  WORKOS_CONNECT_CHROME_CLIENT_ID?: string;
  WORKOS_CONNECT_CLI_CLIENT_ID?: string;
  WORKOS_CONNECT_FIREFOX_CLIENT_ID?: string;
  WORKOS_CONNECT_RAYCAST_CLIENT_ID?: string;
  WORKOS_AUTHKIT_DOMAIN?: string;
  WORKOS_RESOURCE_ORIGIN?: string;
  PUBLIC_ORIGIN?: string;
  TEAK_DEV_API_URL?: string;
};
