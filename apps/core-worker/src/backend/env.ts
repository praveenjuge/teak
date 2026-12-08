import type { CoreOps } from "./background/core";

/**
 * The backend's bindings (worker-configuration.d.ts, from wrangler.jsonc),
 * as every run has them: local runs set their own WorkOS client, and tests
 * may leave out the queues, bucket and self-binding.
 */
export type Env = Omit<
  Cloudflare.Env,
  | "CORE"
  | "INVALID_AUTH_LIMITER"
  | "SWEEPS"
  | "VAULT_BACKUPS"
  | "WORKOS_CLIENT_ID"
> & {
  /**
   * The cross-user sweeps' queue (src/backend/background/sweeps.ts). Absent,
   * the crons queue nothing.
   */
  SWEEPS?: Queue<unknown>;
  /**
   * The private bucket vault backups go to (src/backend/vault/backup.ts).
   * Absent, none are written.
   */
  VAULT_BACKUPS?: R2Bucket;
  /** The shared invalid-credential limit (src/backend/auth/rateLimits.ts). */
  INVALID_AUTH_LIMITER?: RateLimit;
  /**
   * The Core Worker's `CoreOps` entrypoint, over this Worker's self-binding
   * (src/backend/background/core.ts).
   */
  CORE?: CoreOps;
  /** Set where backend analytics are captured; unset, events are dropped. */
  POSTHOG_PROJECT_TOKEN?: string;
  WORKOS_CLIENT_ID: string;
  /** Local runs only: the WorkOS emulator's origin. */
  WORKOS_API_BASE_URL?: string;
  /**
   * Polar (src/billing/polar.ts): the API token
   * checkout and the portal use, its server (`sandbox` or `production`), and
   * the secret Polar's webhooks are signed with. Unset, billing links fail
   * and `/polar/events` answers 404.
   */
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
  /**
   * App Store Connect's webhook secret and the GitHub token that starts the
   * Apple release status check (src/backend/releases/appStoreConnect.ts).
   * Unset, `/app-store-connect/events` answers 404.
   */
  APP_STORE_CONNECT_WEBHOOK_SECRET?: string;
  GITHUB_RELEASE_DISPATCH_TOKEN?: string;
  /**
   * The WorkOS Management API key and origin, for signed-in devices,
   * connected apps and account deletion (src/writes/account).
   */
  WORKOS_API_KEY?: string;
  /** Bearer token for `/internal` routes. Unset, they answer 404. */
  TEAK_API_ADMIN_TOKEN?: string;
  /**
   * The file origin and signing secret, which sign file links in
   * answers (src/reads/cards/fileUrls.ts).
   */
  FILES_BASE?: string;
  FILES_SIGNING_SECRET?: string;
  /**
   * More deployment values the reads depend on (src/reads/context.ts,
   * `ReadEnv`).
   */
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
  /**
   * WorkOS Connect (src/auth/connect.ts): the
   * issuer whose access tokens `/v1` and `/mcp` take (unset, they are
   * refused), and the origin of their audiences (unset, Teak's).
   */
  WORKOS_AUTHKIT_DOMAIN?: string;
  WORKOS_RESOURCE_ORIGIN?: string;
  /**
   * The origins the MCP server names itself by (src/mcp/discovery.ts): a
   * self-hosted deployment's public origin, and the dev deployment's API
   * origin.
   */
  PUBLIC_ORIGIN?: string;
  TEAK_DEV_API_URL?: string;
};
