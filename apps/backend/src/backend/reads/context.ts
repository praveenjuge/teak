import type { D1Client } from "@effect/sql-d1";
import type { SqliteClient } from "@effect/sql-sqlite-do";
import type { ObjectGates } from "../../deletionGate/deletionGate";
import type { JwtClaims } from "../auth/jwksCache";
import type { CoreOps } from "../background/core";
import type { VaultReadCache } from "../search/readCache";

// What every read runs with: the caller's vault (its SQLite, through Effect
// SQL), D1 `teak-global`, the deployment values reads depend on, and
// who is calling. Reads run inside the caller's UserVault, so a vault query
// is an Effect that never waits (`vault/vaultSql.ts`).

/**
 * The caller's vault: the UserVault's SQLite (bun:sqlite in tests), through
 * Effect SQL. Statements answer in place (`vault/vaultSql.ts`).
 */
export interface VaultDb {
  readonly changed?: (table: string, id: string) => void;
  /** The vault's in-memory read cache, dropped on every listed write. */
  readonly readCache?: VaultReadCache;
  readonly sql: SqliteClient.SqliteClient;
}

/** D1 `teak-global`, through Effect SQL (`globalHandle` builds it). */
export interface GlobalDb {
  readonly sql: D1Client.D1Client;
}

export interface ReadEnv {
  AI_PAUSED?: string;
  /** `"true"` where a self-hosted deployment runs without Polar. */
  BILLING_DISABLED?: string;
  BUCKET?: R2Bucket;
  CORE?: CoreOps;
  FILES_BASE?: string;
  FILES_SIGNING_SECRET?: string;
  INBOUND_EMAIL_DOMAIN?: string;
  MINIMUM_ANDROID_APP_VERSION?: string;
  MINIMUM_APPLE_APP_VERSION?: string;
  OBJECT_GATES?: ObjectGates;
  POSTHOG_INTERNAL_ACCOUNTS?: string;
  R2_KEY_PREFIX?: string;
  SIGNUPS_PAUSED?: string;
  SITE_URL?: string;
  TEAK_DEV_APP_URL?: string;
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

export interface SessionCaller {
  claims: JwtClaims;
  emailVerified: boolean;
  owner: ResolvedOwner;
  sessionId: string;
  workosUserId: string;
}

export interface ReadContext {
  env: ReadEnv;
  global: GlobalDb;
  now: number;
  requestUrl: string;
  /** A Teak app's signed-in caller; null for a key or Connect token. */
  session: SessionCaller | null;
  teakUserId: string | null;
  vault: VaultDb;
}
