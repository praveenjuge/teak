/**
 * teak-api's bindings (worker-configuration.d.ts, from wrangler.jsonc), as
 * every run has them: local runs set their own WorkOS client, and may have no
 * Core Worker to bind.
 */
export type Env = Omit<Cloudflare.Env, "CORE" | "WORKOS_CLIENT_ID"> & {
  /**
   * The Core Worker. Absent where none runs beside teak-api: `bun run dev`
   * on the shared deployment, whose Core Worker is remote.
   */
  CORE?: Fetcher;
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
   * no write reaches a vault there until accounts move (Stage C).
   */
  TEAK_API_SERVES_WRITES?: string;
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
};
