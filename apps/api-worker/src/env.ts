import type { CoreBackground } from "./background/core";

/**
 * teak-api's bindings (worker-configuration.d.ts, from wrangler.jsonc), as
 * every run has them: local runs set their own WorkOS client, and may have no
 * Core Worker to bind.
 */
export type Env = Omit<
  Cloudflare.Env,
  | "CORE"
  | "CORE_BACKGROUND"
  | "INVALID_AUTH_LIMITER"
  | "SWEEPS"
  | "VAULT_BACKUPS"
  | "WORKOS_CLIENT_ID"
> & {
  /**
   * The cross-user sweeps' queue (src/background/sweeps.ts). Absent where
   * teak-api runs without it; the crons then queue nothing.
   */
  SWEEPS?: Queue<unknown>;
  /**
   * The private bucket vault backups go to (src/vault/backup.ts). Absent,
   * none are written.
   */
  VAULT_BACKUPS?: R2Bucket;
  /** The shared invalid-credential limit (src/auth/rateLimits.ts). */
  INVALID_AUTH_LIMITER?: RateLimit;
  /**
   * The Core Worker. Absent where none runs beside teak-api: `bun run dev`
   * on the shared deployment, whose Core Worker is remote.
   */
  CORE?: Fetcher;
  /**
   * The Core Worker's `TeakApiBackground` entrypoint, which starts the
   * Workflows a vault's outbox hands over (src/background/core.ts). Absent
   * with `CORE`.
   */
  CORE_BACKGROUND?: CoreBackground;
  /** Set where backend analytics are captured; unset, events are dropped. */
  POSTHOG_PROJECT_TOKEN?: string;
  WORKOS_CLIENT_ID: string;
  /** Local runs only: the WorkOS emulator's origin. */
  WORKOS_API_BASE_URL?: string;
  /**
   * The Convex deployment's HTTP origin (`https://<name>.convex.site`) the
   * account copy reads. Unset, `/internal` routes answer 404.
   */
  CONVEX_SITE_URL?: string;
  /** That deployment's own WORKFLOW_RPC_SECRET, which signs the copy's reads. */
  WORKFLOW_RPC_SECRET?: string;
  /**
   * `"true"` where teak-api takes writes: local stacks only
   * (scripts/dev/teak-api.ts sets it). The deployed Worker has it unset, so
   * a vault takes writes only once its account moves (src/writeAccess.ts).
   */
  TEAK_API_SERVES_WRITES?: string;
  /**
   * Where an account the routing table doesn't know goes, `convex` or
   * `cloudflare` (src/router/accounts.ts): a new account. `convex` until new
   * sign-ups move to teak-api, set together with Convex's own
   * `NEW_ACCOUNT_BACKEND`.
   */
  NEW_ACCOUNT_BACKEND?: string;
  /**
   * Polar (src/billing/polar.ts), named as Convex names them: the API token
   * checkout and the portal use, its server (`sandbox` or `production`), and
   * the secret Polar's webhooks are signed with. Unset, billing links fail
   * and `/polar/events` answers 404.
   */
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
  /**
   * The WorkOS Management API key and origin, for signed-in devices,
   * connected apps and account deletion (src/writes/account).
   */
  WORKOS_API_KEY?: string;
  /** Bearer token for `/internal` routes. Unset, they answer 404. */
  TEAK_API_ADMIN_TOKEN?: string;
  /**
   * The files Worker's origin and signing secret, which sign file links in
   * answers, as Convex's do (src/reads/cards/fileUrls.ts).
   */
  FILES_BASE?: string;
  FILES_SIGNING_SECRET?: string;
  /**
   * More of Convex's deployment values its reads depend on, named as Convex
   * names them (src/reads/context.ts, `ReadEnv`).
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
   * WorkOS Connect (src/auth/connect.ts), named as Convex names them: the
   * issuer whose access tokens `/v1` and `/mcp` take (unset, they are
   * refused), and the origin of their audiences (unset, Teak's).
   */
  WORKOS_AUTHKIT_DOMAIN?: string;
  WORKOS_RESOURCE_ORIGIN?: string;
  /**
   * The origins the MCP server names itself by (src/mcp/discovery.ts), as
   * Convex's `getPublicMcpUrl` reads them: a self-hosted deployment's
   * public origin, and the dev deployment's API origin.
   */
  PUBLIC_ORIGIN?: string;
  TEAK_DEV_API_URL?: string;
};
