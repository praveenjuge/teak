import {
  type AccountBackend,
  type AccountRoute,
  type AccountRouteKey,
  isAccountBackend,
  type NewAccountBackend,
} from "@teak/files-protocol";
import { drizzle } from "drizzle-orm/d1";
import * as globalSchema from "../global/schema";
import { findSender } from "../inbound/ingest";

// The routing table: D1 `accounts`, one row per account Teak knows, saying
// which backend serves it. The edge proxy, Save by email and Polar's webhooks
// ask `routeAccount` per request (over the `EdgeRouter` entrypoint); teak-api
// takes an account's writes only while its row says `cloudflare`
// (src/writeAccess.ts). Every existing Convex account is backfilled as
// `convex`, so an account with no row is new, and goes where
// `NEW_ACCOUNT_BACKEND` says (`convex` until new sign-ups move, phase 15).

export interface RouterEnv {
  GLOBAL_DB: D1Database;
  NEW_ACCOUNT_BACKEND?: string;
}

export interface AccountRow {
  backend: AccountBackend;
  move_id: string | null;
  teak_user_id: string;
  updated_at: number;
  workos_user_id: string | null;
}

/** Where an account the table doesn't know goes. */
export const newAccountBackend = (env: {
  NEW_ACCOUNT_BACKEND?: string;
}): NewAccountBackend =>
  env.NEW_ACCOUNT_BACKEND?.trim().toLowerCase() === "cloudflare"
    ? "cloudflare"
    : "convex";

const ACCOUNT_COLUMNS =
  "teak_user_id, workos_user_id, backend, move_id, updated_at";

export const readAccount = async (
  db: D1Database,
  teakUserId: string
): Promise<AccountRow | null> => {
  const row = await db
    .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE teak_user_id = ?`)
    .bind(teakUserId)
    .first<AccountRow>();
  return row && isAccountBackend(row.backend) ? row : null;
};

const readAccountByWorkosUser = (db: D1Database, workosUserId: string) =>
  db
    .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE workos_user_id = ?`)
    .bind(workosUserId)
    .first<AccountRow>();

/** The backend an account's row names, or null without one. */
export const accountBackend = async (
  db: D1Database,
  teakUserId: string
): Promise<AccountBackend | null> =>
  (await readAccount(db, teakUserId))?.backend ?? null;

const known = (row: AccountRow): AccountRoute => ({
  backend: row.backend,
  known: true,
  teakUserId: row.teak_user_id,
});

/**
 * An owner the table has no row for. D1 `users` holds the accounts teak-api
 * copied from Convex (shadowed ones) and the ones born here, which always
 * have a row: a copied owner without one still lives on Convex.
 */
const unrowedOwner = (
  env: RouterEnv,
  teakUserId: string | null,
  copied: boolean
): AccountRoute =>
  copied
    ? { backend: "convex", known: true, teakUserId }
    : { backend: newAccountBackend(env), known: false, teakUserId };

const ownerByWorkosUser = async (env: RouterEnv, workosUserId: string) => {
  const row = await readAccountByWorkosUser(env.GLOBAL_DB, workosUserId);
  if (row && isAccountBackend(row.backend)) {
    return known(row);
  }
  const copied = await env.GLOBAL_DB.prepare(
    "SELECT teak_user_id FROM users WHERE workos_user_id = ? AND deleted_at IS NULL LIMIT 1"
  )
    .bind(workosUserId)
    .first<{ teak_user_id: string }>();
  return unrowedOwner(env, copied?.teak_user_id ?? null, Boolean(copied));
};

const ownerById = async (env: RouterEnv, teakUserId: string) => {
  const row = await readAccount(env.GLOBAL_DB, teakUserId);
  if (row) {
    return known(row);
  }
  const copied = await env.GLOBAL_DB.prepare(
    "SELECT 1 FROM users WHERE teak_user_id = ? LIMIT 1"
  )
    .bind(teakUserId)
    .first();
  return unrowedOwner(env, teakUserId, Boolean(copied));
};

/** Answers which backend serves the account a request names. */
export const routeAccount = async (
  env: RouterEnv,
  key: AccountRouteKey
): Promise<AccountRoute> => {
  if ("workosUserId" in key) {
    return await ownerByWorkosUser(env, key.workosUserId);
  }
  if ("teakUserId" in key) {
    return await ownerById(env, key.teakUserId);
  }
  if ("apiKeyHash" in key) {
    // A key D1 holds names its owner; one it doesn't is Convex's to check
    // (or no one's), so the edge falls back to the owner Convex resolved.
    const owner = await env.GLOBAL_DB.prepare(
      "SELECT owner_id FROM api_keys WHERE hash = ? LIMIT 1"
    )
      .bind(key.apiKeyHash)
      .first<{ owner_id: string }>();
    return owner
      ? await ownerById(env, owner.owner_id)
      : { backend: newAccountBackend(env), known: false, teakUserId: null };
  }
  if ("sender" in key) {
    // Save by email names an account by its sign-in address. D1 knows the
    // addresses of accounts born here and of copied ones; any other sender
    // is Convex's to find, as long as Convex runs.
    const owner = await findSender(
      drizzle(env.GLOBAL_DB, { schema: globalSchema }),
      key.sender
    );
    return owner
      ? await ownerById(env, owner)
      : { backend: "convex", known: false, teakUserId: null };
  }
  return { backend: newAccountBackend(env), known: false, teakUserId: null };
};

/**
 * Records an account the table doesn't know, as `backend`. A row that exists
 * is left as it is: a move or a backfill never races a sign-up into a
 * different backend.
 */
export const registerAccount = async (
  db: D1Database,
  account: {
    backend: NewAccountBackend;
    teakUserId: string;
    workosUserId: string | null;
  },
  now: number = Date.now()
): Promise<boolean> => {
  const result = await db
    .prepare(
      "INSERT INTO accounts (teak_user_id, workos_user_id, backend, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING"
    )
    .bind(account.teakUserId, account.workosUserId, account.backend, now, now)
    .run();
  return result.meta.changes === 1;
};

/**
 * Moves an account's row from one of `from` to `to`, only while it still
 * says one of them (and, when `moveId` is given, while that move holds it).
 * Answers whether it changed.
 */
export const setAccountBackend = async (
  db: D1Database,
  teakUserId: string,
  change: {
    from: readonly AccountBackend[];
    moveId?: string | null;
    to: AccountBackend;
    /** The move that holds the account afterwards (null releases it). */
    holder?: string | null;
  },
  now: number = Date.now()
): Promise<boolean> => {
  const placeholders = change.from.map(() => "?").join(", ");
  const holderClause = change.moveId === undefined ? "" : " AND move_id IS ?";
  const result = await db
    .prepare(
      `UPDATE accounts SET backend = ?, move_id = ?, updated_at = ? WHERE teak_user_id = ? AND backend IN (${placeholders})${holderClause}`
    )
    .bind(
      change.to,
      change.holder ?? null,
      now,
      teakUserId,
      ...change.from,
      ...(change.moveId === undefined ? [] : [change.moveId])
    )
    .run();
  return result.meta.changes === 1;
};

/** Teak user IDs of every account on teak-api, after `after`, in order. */
export const cloudflareAccountIds = async (
  db: D1Database,
  after: string | null,
  limit: number
): Promise<string[]> => {
  const { results } = await db
    .prepare(
      "SELECT teak_user_id FROM accounts WHERE backend = 'cloudflare' AND teak_user_id > ? ORDER BY teak_user_id LIMIT ?"
    )
    .bind(after ?? "", limit)
    .all<{ teak_user_id: string }>();
  return results.map((row) => row.teak_user_id);
};

/** Whether any account is on teak-api. */
export const hasCloudflareAccounts = async (db: D1Database) =>
  Boolean(
    await db
      .prepare("SELECT 1 FROM accounts WHERE backend = 'cloudflare' LIMIT 1")
      .first()
  );
