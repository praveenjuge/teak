import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type { JWTPayload } from "jose";
import type * as globalSchema from "../global/schema";
import type * as vaultSchema from "../vault/schema";

// What every read runs with: the caller's vault (its SQLite, through
// Drizzle), D1 `teak-global`, the values Convex's functions read from their
// environment, and who is calling. Reads run inside the caller's UserVault,
// so vault queries are synchronous SQLite calls in place.

/** The caller's vault: the UserVault's SQLite (bun:sqlite in tests). */
export type VaultDb = BaseSQLiteDatabase<"sync", unknown, typeof vaultSchema>;

/** D1 `teak-global`. */
export type GlobalDb = DrizzleD1Database<typeof globalSchema>;

/**
 * The deployment values Convex's read code reads from its environment,
 * named as Convex names them, so teak-api answers as Convex does when it
 * holds the same values (.agents/guides/environment.md).
 */
export interface ReadEnv {
  /** `"true"` while AI work is paused (the Core Worker's switch). */
  AI_PAUSED?: string;
  /** `"true"` where a self-hosted deployment runs without Polar. */
  BILLING_DISABLED?: string;
  /** The Convex deployment this teak-api shadows, which AI usage is attributed to. */
  CONVEX_SITE_URL?: string;
  /** The Core Worker (Vectorize, signed links it serves). */
  CORE?: Fetcher;
  /** The files Worker's origin, which signed file links point at. */
  FILES_BASE?: string;
  FILES_SIGNING_SECRET?: string;
  /** The domain save-by-email accepts mail for. */
  INBOUND_EMAIL_DOMAIN?: string;
  MINIMUM_ANDROID_APP_VERSION?: string;
  MINIMUM_APPLE_APP_VERSION?: string;
  /** Addresses and `@domain`s analytics marks internal. */
  POSTHOG_INTERNAL_ACCOUNTS?: string;
  /** `""` in production, `dev/` in development. */
  R2_KEY_PREFIX?: string;
  /** `"true"` while new sign-ups are paused. */
  SIGNUPS_PAUSED?: string;
  /** The web app's origin. */
  SITE_URL?: string;
  TEAK_DEV_APP_URL?: string;
  /** `"true"` on Convex's development deployment and local backends. */
  TEAK_DEV_DEPLOYMENT?: string;
  WORKOS_CLIENT_ID: string;
  WORKOS_CONNECT_CHROME_CLIENT_ID?: string;
  WORKOS_CONNECT_CLI_CLIENT_ID?: string;
  WORKOS_CONNECT_FIREFOX_CLIENT_ID?: string;
  WORKOS_CONNECT_RAYCAST_CLIENT_ID?: string;
}

/** Why a session's WorkOS user has no Teak owner (`workos/identity.ts`). */
export type DeniedReason =
  | "deleted_user"
  | "deleting_user"
  | "duplicate_mapping"
  | "missing_mapping"
  | "verify_email"
  | "workos_deleted_user";

export type ResolvedOwner =
  | { status: "ok"; teakUserId: string }
  | { reason: DeniedReason; status: "denied" };

/** A verified AuthKit session and the Teak owner it resolves to. */
export interface SessionCaller {
  /** The token's claims, as Convex's `ctx.auth.getUserIdentity()` passes them. */
  claims: JWTPayload;
  emailVerified: boolean;
  owner: ResolvedOwner;
  sessionId: string;
  workosUserId: string;
}

export interface ReadContext {
  env: ReadEnv;
  global: GlobalDb;
  /** The time the read runs at, in ms. */
  now: number;
  /** The URL the request came to, which some answers build links from. */
  requestUrl: string;
  /** The app API's caller; null for `/v1` and signed-out calls. */
  session: SessionCaller | null;
  /**
   * A shadow read (src/shadow): Convex already answered it, so it must
   * leave no trace a real read would, such as AI usage attributed to the
   * account.
   */
  shadow: boolean;
  /**
   * The Teak user the read is for: a session's owner when it resolves (as
   * Convex's `getSessionUser`), or the `/v1` caller. Null reads as no one.
   */
  teakUserId: string | null;
  vault: VaultDb;
}
