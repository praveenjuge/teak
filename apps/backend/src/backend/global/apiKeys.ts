import { Data, Effect, Schema } from "effect";
import type { SqlError } from "effect/sql";
import { randomHex, sha256Hex } from "../../services/crypto";
import { asGlobalFailure } from "../../services/globalDatabase";
import { API_KEY_TOKEN_PREFIX } from "../auth/apiKeyFormat";
import type { GlobalDb } from "../reads/context";
import { newDocumentId } from "../writes/store";

// Teak's API keys in D1 `api_keys`: a key is
// `teakapi_secret_live_<lookup>_<secret>`, and only its SHA-256 is stored,
// found by its 8-character lookup prefix.

const ApiKeySqlRow = Schema.Struct({
  creation_time: Schema.Number,
  env: Schema.String,
  expires_at: Schema.NullOr(Schema.Number),
  grace_period_end: Schema.NullOr(Schema.Number),
  hash: Schema.String,
  id: Schema.String,
  key_prefix: Schema.String,
  last_used_at: Schema.NullOr(Schema.Number),
  lookup_prefix: Schema.String,
  metadata: Schema.NullOr(Schema.fromJsonString(Schema.Unknown)),
  name: Schema.String,
  owner_id: Schema.String,
  remaining: Schema.NullOr(Schema.Number),
  revoked_at: Schema.NullOr(Schema.Number),
  rotated_from_id: Schema.NullOr(Schema.String),
  scopes: Schema.fromJsonString(Schema.Array(Schema.String)),
  status: Schema.String,
  tags: Schema.fromJsonString(Schema.Array(Schema.String)),
  type: Schema.String,
});
const decodeKeyRows = Schema.decodeUnknownEffect(Schema.Array(ApiKeySqlRow));

export interface ApiKeyRow {
  creationTime: number;
  env: string;
  expiresAt: number | null;
  gracePeriodEnd: number | null;
  hash: string;
  id: string;
  lastUsedAt: number | null;
  lookupPrefix: string;
  name: string;
  ownerId: string;
  remaining: number | null;
  scopes: string[];
  status: string;
  type: string;
}

const apiKeyRows = (
  query: Effect.Effect<readonly object[], SqlError.SqlError>
) =>
  asGlobalFailure(
    query.pipe(
      Effect.flatMap(decodeKeyRows),
      Effect.map((rows) =>
        rows.map((row): ApiKeyRow => ({
          creationTime: row.creation_time,
          env: row.env,
          expiresAt: row.expires_at,
          gracePeriodEnd: row.grace_period_end,
          hash: row.hash,
          id: row.id,
          lastUsedAt: row.last_used_at,
          lookupPrefix: row.lookup_prefix,
          name: row.name,
          ownerId: row.owner_id,
          remaining: row.remaining,
          scopes: [...row.scopes],
          status: row.status,
          type: row.type,
        }))
      )
    )
  );
export type ApiKeyStatus =
  "active" | "disabled" | "revoked" | "rotating" | "expired" | "exhausted";

export const API_KEY_LIST_LIMIT = 100;

const LAST_USED_AT_THROTTLE_MS = 60_000;

export class ApiKeyRevokeRefused extends Data.TaggedError(
  "ApiKeyRevokeRefused"
)<{ readonly message: string }> {}

const hashOf = (key: string) => sha256Hex(key);

const sameHash = (a: string, b: string) => {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    // eslint-disable-next-line no-bitwise -- a constant-time compare.
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
};

export const listKeysByStatus = (
  db: GlobalDb,
  ownerId: string,
  status: ApiKeyStatus
) =>
  apiKeyRows(
    db.sql`SELECT * FROM api_keys WHERE owner_id = ${ownerId} AND status = ${status} ORDER BY creation_time LIMIT ${API_KEY_LIST_LIMIT}`
  );

/**
 * The component's `create` for a live secret key with Teak's one scope:
 * stores its hash and answers the key, which is never stored.
 */
export const insertKey = Effect.fn("apiKeys.insert")(function* (
  db: GlobalDb,
  args: { name: string; now: number; ownerId: string; scopes: string[] }
) {
  const lookupPrefix = yield* randomHex(8);
  const key = [
    API_KEY_TOKEN_PREFIX,
    "secret",
    "live",
    lookupPrefix,
    yield* randomHex(64),
  ].join("_");
  const keyId = newDocumentId();
  const hash = yield* hashOf(key);
  const { sql } = db;
  yield* asGlobalFailure(
    sql`INSERT INTO api_keys ${sql.insert({
      id: keyId,
      creation_time: args.now,
      hash,
      lookup_prefix: lookupPrefix,
      key_prefix: API_KEY_TOKEN_PREFIX,
      type: "secret",
      env: "live",
      owner_id: args.ownerId,
      name: args.name,
      scopes: JSON.stringify(args.scopes),
      tags: "[]",
      status: "active",
    })}`
  );
  return { key, keyId, lookupPrefix };
});

export const revokeKey = Effect.fn("apiKeys.revoke")(function* (
  db: GlobalDb,
  args: { keyId: string; now: number; ownerId: string }
) {
  const [key] = yield* apiKeyRows(
    db.sql`SELECT * FROM api_keys WHERE id = ${args.keyId} LIMIT 1`
  );
  if (!key) {
    return yield* new ApiKeyRevokeRefused({ message: "key not found" });
  }
  if (key.ownerId !== args.ownerId) {
    return yield* new ApiKeyRevokeRefused({
      message: "unauthorized: key does not belong to owner",
    });
  }
  if (key.status === "revoked") {
    return null;
  }
  yield* asGlobalFailure(
    db.sql`UPDATE api_keys SET status = 'revoked', revoked_at = ${args.now} WHERE id = ${key.id}`
  );
  return key.hash;
});

export interface ValidatedKey {
  env: string;
  keyId: string;
  ownerId: string;
  scopes: string[];
  type: string;
}

/**
 * The stored key a token names, read-only: false for a token that isn't
 * shaped like a key, null for one D1 holds no key for.
 */
export const findKey = Effect.fnUntraced(function* (
  db: GlobalDb,
  token: string
) {
  const parts = token.split("_");
  const lookupPrefix = parts[3];
  if (parts.length !== 5 || lookupPrefix?.length !== 8) {
    return false as const;
  }
  const candidates = yield* apiKeyRows(
    db.sql`SELECT * FROM api_keys WHERE lookup_prefix = ${lookupPrefix}`
  );
  const hash = yield* hashOf(token);
  return candidates.find((candidate) => sameHash(candidate.hash, hash)) ?? null;
});

export const keyRefusal = (
  key: ApiKeyRow,
  now: number
): "expired" | "exhausted" | "inactive" | null => {
  if (
    key.status === "revoked" ||
    key.status === "disabled" ||
    key.status === "exhausted"
  ) {
    return "inactive";
  }
  if (key.expiresAt && key.expiresAt <= now) {
    return "expired";
  }
  if (
    key.status === "rotating" &&
    key.gracePeriodEnd &&
    key.gracePeriodEnd <= now
  ) {
    return "expired";
  }
  if (key.remaining !== null && key.remaining <= 0) {
    return "exhausted";
  }
  return null;
};

/**
 * The stored key whose hash matches the token, null for a token D1 holds no key
 * for, false for a key it won't accept. Marks a key whose time ran out
 * `expired`, counts down `remaining`, and stamps `lastUsedAt` at most once a
 * minute.
 */
export const validateKey = Effect.fn("apiKeys.validate")(function* (
  db: GlobalDb,
  token: string,
  now: number
) {
  const key = yield* findKey(db, token);
  if (!key) {
    return key;
  }
  const refusal = keyRefusal(key, now);
  if (refusal) {
    if (refusal !== "inactive") {
      yield* asGlobalFailure(
        db.sql`UPDATE api_keys SET status = ${refusal} WHERE id = ${key.id}`
      );
    }
    return false as const;
  }
  const patch: { last_used_at?: number; remaining?: number; status?: string } =
    {};
  if (key.remaining !== null) {
    patch.remaining = key.remaining - 1;
    if (patch.remaining === 0) {
      patch.status = "exhausted";
    }
  }
  if (!key.lastUsedAt || now - key.lastUsedAt >= LAST_USED_AT_THROTTLE_MS) {
    patch.last_used_at = now;
  }
  if (Object.keys(patch).length) {
    yield* asGlobalFailure(
      db.sql`UPDATE api_keys SET ${db.sql.update(patch)} WHERE id = ${key.id}`
    );
  }
  return {
    keyId: key.id,
    ownerId: key.ownerId,
    type: key.type,
    env: key.env,
    scopes: key.scopes,
  } satisfies ValidatedKey;
});

/**
 * Whether the owner of a key is live: a user row of theirs, not being
 * deleted, with a verified address. Found by the token's lookup prefix, so it
 * can be read beside the key itself; `ownerId` is the validated key's.
 */
export const keyOwnerCheck = Effect.fnUntraced(function* (
  db: GlobalDb,
  token: string
) {
  const lookupPrefix = token.split("_")[3] ?? "";
  const rows = yield* asGlobalFailure(
    db.sql<{
      deletedAt: number | null;
      deletionStartedAt: number | null;
      emailVerified: number | null;
      teakUserId: string;
      workosDeletedAt: number | null;
      workosUserId: string | null;
    }>`SELECT teak_user_id AS "teakUserId", workos_user_id AS "workosUserId", deleted_at AS "deletedAt", workos_deleted_at AS "workosDeletedAt", deletion_started_at AS "deletionStartedAt", email_verified AS "emailVerified" FROM users WHERE teak_user_id IN (SELECT owner_id FROM api_keys WHERE lookup_prefix = ${lookupPrefix})`
  );
  return (ownerId: string) => {
    const row = rows.find((owner) => owner.teakUserId === ownerId);
    return Boolean(
      row?.workosUserId &&
      row.deletedAt === null &&
      row.workosDeletedAt === null &&
      row.deletionStartedAt === null &&
      row.emailVerified !== 0
    );
  };
});

export const API_KEY_ACCESS = "full_access";

const LIVE_KEY_STATUSES = [
  "active",
  "disabled",
  "rotating",
  "expired",
  "exhausted",
] as const;

export const liveKeys = (db: GlobalDb, ownerId: string) =>
  Effect.forEach(
    LIVE_KEY_STATUSES,
    (status) => listKeysByStatus(db, ownerId, status),
    { concurrency: "unbounded" }
  ).pipe(Effect.map((pages) => pages.flat()));

export const listedApiKey = (key: ApiKeyRow) => ({
  id: key.id,
  name: key.name,
  keyPrefix: key.lookupPrefix,
  maskedKey: `${API_KEY_TOKEN_PREFIX}_${key.type === "publishable" ? "pub" : "secret"}_${key.env}_${key.lookupPrefix}_••••••••`,
  access: API_KEY_ACCESS,
  status: key.status === "revoked" ? "expired" : key.status,
  createdAt: key.creationTime,
  updatedAt: key.creationTime,
  ...(key.lastUsedAt === null ? {} : { lastUsedAt: key.lastUsedAt }),
});

export const listApiKeys = (db: GlobalDb, ownerId: string) =>
  liveKeys(db, ownerId).pipe(
    Effect.map((keys) =>
      keys
        .map(listedApiKey)
        .sort((left, right) => right.createdAt - left.createdAt)
    )
  );
