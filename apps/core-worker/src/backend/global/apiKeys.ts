import { API_KEY_TOKEN_PREFIX } from "@teak/shared/apiKeyFormat";
import { sha256Hex } from "@teak/shared/files/hash";
import { and, eq } from "drizzle-orm";
import { Data, Effect } from "effect";
import { onGlobal } from "../../services/globalDatabase";
import type { GlobalDb } from "../reads/context";
import { newDocumentId } from "../writes/store";
import { apiKeys, users } from "./schema";

// Teak's API keys in D1 `api_keys`: a key is
// `teakapi_secret_live_<lookup>_<secret>`, and only its SHA-256 is stored,
// found by its 8-character lookup prefix.

export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type ApiKeyStatus =
  | "active"
  | "disabled"
  | "revoked"
  | "rotating"
  | "expired"
  | "exhausted";

/** The component's `list` page size, and Teak's `LIST_LIMIT`. */
export const API_KEY_LIST_LIMIT = 100;

const LAST_USED_AT_THROTTLE_MS = 60_000;

const randomHex = (length: number) => {
  const bytes = new Uint8Array(length / 2);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
};

/** The component's refusal to revoke a missing or another owner's key. */
export class ApiKeyRevokeRefused extends Data.TaggedError(
  "ApiKeyRevokeRefused"
)<{ readonly message: string }> {}

const hashOf = (key: string) => Effect.promise(() => sha256Hex(key));

/** `timingSafeEqual` from the component. */
const sameHash = (a: string, b: string) => {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    // biome-ignore lint/suspicious/noBitwiseOperators: a constant-time compare.
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
};

/**
 * The component's `list` for one status: at most 100, in the index's order
 * (`by_owner_status`, then creation).
 */
export const listKeysByStatus = (
  db: GlobalDb,
  ownerId: string,
  status: ApiKeyStatus
) =>
  onGlobal(db, (global) =>
    global
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.ownerId, ownerId), eq(apiKeys.status, status)))
      .orderBy(apiKeys.creationTime)
      .limit(API_KEY_LIST_LIMIT)
  );

/**
 * The component's `create` for a live secret key with Teak's one scope:
 * stores its hash and answers the key, which is never stored.
 */
export const insertKey = Effect.fn("apiKeys.insert")(function* (
  db: GlobalDb,
  args: { name: string; now: number; ownerId: string; scopes: string[] }
) {
  const lookupPrefix = randomHex(8);
  const key = [
    API_KEY_TOKEN_PREFIX,
    "secret",
    "live",
    lookupPrefix,
    randomHex(64),
  ].join("_");
  const keyId = newDocumentId();
  const hash = yield* hashOf(key);
  yield* onGlobal(db, (global) =>
    global.insert(apiKeys).values({
      id: keyId,
      creationTime: args.now,
      hash,
      lookupPrefix,
      keyPrefix: API_KEY_TOKEN_PREFIX,
      type: "secret",
      env: "live",
      ownerId: args.ownerId,
      name: args.name,
      scopes: args.scopes,
      tags: [],
      status: "active",
    })
  );
  return { key, keyId, lookupPrefix };
});

/**
 * The component's `revoke`: the owner's key becomes revoked (a no-op when it
 * already is). Throws as the component does for another owner's or a
 * missing key. Answers the revoked key's hash, or null when nothing changed.
 */
export const revokeKey = Effect.fn("apiKeys.revoke")(function* (
  db: GlobalDb,
  args: { keyId: string; now: number; ownerId: string }
) {
  const [key] = yield* onGlobal(db, (global) =>
    global.select().from(apiKeys).where(eq(apiKeys.id, args.keyId)).limit(1)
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
  yield* onGlobal(db, (global) =>
    global
      .update(apiKeys)
      .set({ status: "revoked", revokedAt: args.now })
      .where(eq(apiKeys.id, key.id))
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
  const candidates = yield* onGlobal(db, (global) =>
    global.select().from(apiKeys).where(eq(apiKeys.lookupPrefix, lookupPrefix))
  );
  const hash = yield* hashOf(token);
  return candidates.find((candidate) => sameHash(candidate.hash, hash)) ?? null;
});

/**
 * Why the component's `validate` refuses a stored key at `now`, or null when
 * it accepts it: `expired` and `exhausted` are statuses `validate` then
 * writes, `inactive` a status the key already has.
 */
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
 * The component's `validate`: the stored key whose hash matches the token,
 * when it is still usable. Like the component, it marks a key whose time ran
 * out `expired`, counts down `remaining`, and stamps `lastUsedAt` at most
 * once a minute. Its usage counter has no home here. Answers null for a
 * token D1 holds no key for, and false for a key it won't accept.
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
      yield* onGlobal(db, (global) =>
        global
          .update(apiKeys)
          .set({ status: refusal })
          .where(eq(apiKeys.id, key.id))
      );
    }
    return false as const;
  }
  const patch: Partial<ApiKeyRow> = {};
  if (key.remaining !== null) {
    patch.remaining = key.remaining - 1;
    if (patch.remaining === 0) {
      patch.status = "exhausted";
    }
  }
  if (!key.lastUsedAt || now - key.lastUsedAt >= LAST_USED_AT_THROTTLE_MS) {
    patch.lastUsedAt = now;
  }
  if (Object.keys(patch).length) {
    yield* onGlobal(db, (global) =>
      global.update(apiKeys).set(patch).where(eq(apiKeys.id, key.id))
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
 * `resolveStoredOwner` for an owner ID a credential names: the user row it
 * names, live, not being deleted, with a verified address.
 */
export const storedOwnerIsLive = Effect.fnUntraced(function* (
  db: GlobalDb,
  teakUserId: string
) {
  const [row] = yield* onGlobal(db, (global) =>
    global
      .select({
        workosUserId: users.workosUserId,
        deletedAt: users.deletedAt,
        workosDeletedAt: users.workosDeletedAt,
        deletionStartedAt: users.deletionStartedAt,
        emailVerified: users.emailVerified,
      })
      .from(users)
      .where(eq(users.teakUserId, teakUserId))
      .limit(2)
  );
  return Boolean(
    row?.workosUserId &&
      row.deletedAt === null &&
      row.workosDeletedAt === null &&
      row.deletionStartedAt === null &&
      row.emailVerified !== false
  );
});

/** Teak's one key scope. */
export const API_KEY_ACCESS = "full_access";

const LIVE_KEY_STATUSES = [
  "active",
  "disabled",
  "rotating",
  "expired",
  "exhausted",
] as const;

/** `getComponentKeysForOwner`: every key that isn't revoked. */
export const liveKeys = (db: GlobalDb, ownerId: string) =>
  Effect.forEach(
    LIVE_KEY_STATUSES,
    (status) => listKeysByStatus(db, ownerId, status),
    { concurrency: "unbounded" }
  ).pipe(Effect.map((pages) => pages.flat()));

/** `mapComponentKey`: a key as Settings lists it. */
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

/** `listUserApiKeys`: newest first. */
export const listApiKeys = (db: GlobalDb, ownerId: string) =>
  liveKeys(db, ownerId).pipe(
    Effect.map((keys) =>
      keys
        .map(listedApiKey)
        .sort((left, right) => right.createdAt - left.createdAt)
    )
  );
