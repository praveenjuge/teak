import { API_KEY_NAME_MAX_LENGTH } from "@teak/shared/apiKeyName";
import { Effect, Schema } from "effect";
import {
  API_KEY_ACCESS,
  API_KEY_LIST_LIMIT,
  insertKey,
  listKeysByStatus,
  liveKeys,
  revokeKey,
} from "../global/apiKeys";
import { checkLimit, spendLimit } from "../writes/rateLimits";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  failure,
  owner,
} from "./context";

// Settings' API keys (`apiKeys.ts`): mint, list, revoke, revoke all and
// regenerate, on D1 `api_keys` (src/global/apiKeys.ts). Minting spends the
// owner's `apiKeyCreation` limit in their vault. There is no validation
// cache: the backend reads each key's hash in one indexed D1 read, and only the
// edge's own identity cache has to forget a revoked key: that purge waits in
// the vault's outbox.

const API_KEY_NAME_DEFAULT = "Default API key";
const MAX_ACTIVE_KEYS_PER_OWNER = 10;
/** `cleanApiKeyName`: one line within 64 characters, or the default. */
export const cleanApiKeyName = (name: string | undefined): string =>
  Array.from(name?.replace(/\s+/g, " ").trim() ?? "")
    .slice(0, API_KEY_NAME_MAX_LENGTH)
    .join("")
    .trim() || API_KEY_NAME_DEFAULT;

const KEY_MINTING_LIMITED = "Too many API keys created. Try again in a minute.";

/**
 * Mints a key once the owner's `apiKeyCreation` limit has a token. The vault
 * write commits on its own, so the token is checked first and spent only
 * with the key, and a full account doesn't spend it.
 */
const mintKey = Effect.fn("apiKeys.mint")(function* (
  ctx: AccountContext,
  ownerId: string,
  name: string,
  beforeMint: Effect.Effect<void, unknown> = Effect.void
) {
  const limited = () => Effect.fail(failure(KEY_MINTING_LIMITED));
  if (
    !(yield* ctx.writing((w) =>
      checkLimit(w, "apiKeyCreation", { key: ownerId })
    )).ok
  ) {
    return yield* limited();
  }
  yield* beforeMint;
  if (
    !(yield* ctx.writing((w) =>
      spendLimit(w, "apiKeyCreation", { key: ownerId })
    )).ok
  ) {
    return yield* limited();
  }
  const created = yield* ctx.d1((db) =>
    insertKey(db, {
      name,
      now: ctx.now,
      ownerId,
      scopes: [API_KEY_ACCESS],
    })
  );
  return {
    id: created.keyId,
    name,
    keyPrefix: created.lookupPrefix,
    key: created.key,
    access: API_KEY_ACCESS,
    source: "component" as const,
    status: "active" as const,
    createdAt: ctx.now,
  };
});

/** `revokeComponentKey`: revokes the key; its next request is refused. */
const revoke = (ctx: AccountContext, ownerId: string, keyId: string) =>
  ctx.d1((db) => revokeKey(db, { keyId, now: ctx.now, ownerId }));

const activeKeys = (ctx: AccountContext, ownerId: string) =>
  ctx.d1((db) => listKeysByStatus(db, ownerId, "active"));

export const API_KEY_WRITES: AccountWrites = {
  "apiKeys:createUserApiKey": accountWrite(
    Schema.Struct({ name: Schema.optional(Schema.String) }),
    Effect.fn("apiKeys.create")(function* (ctx, args) {
      const { teakUserId } = yield* owner(ctx);
      return yield* mintKey(
        ctx,
        teakUserId,
        cleanApiKeyName(args.name),
        Effect.gen(function* () {
          const active = yield* activeKeys(ctx, teakUserId);
          if (active.length >= MAX_ACTIVE_KEYS_PER_OWNER) {
            return yield* Effect.fail(
              failure("Active API key limit reached. Revoke unused keys first.")
            );
          }
        })
      );
    })
  ),
  "apiKeys:revokeUserApiKey": accountWrite(
    Schema.Struct({ keyId: Schema.String }),
    Effect.fn("apiKeys.revoke")(function* (ctx, { keyId }) {
      const { teakUserId } = yield* owner(ctx);
      yield* revoke(ctx, teakUserId, keyId);
      return null;
    })
  ),
  // Revokes every page now, and answers as if for the first page of 100.
  "apiKeys:revokeAllUserApiKeys": accountWrite(
    Schema.Struct({}),
    Effect.fn("apiKeys.revokeAll")(function* (ctx) {
      const { teakUserId } = yield* owner(ctx);
      let first: { hasMore: boolean; revokedCount: number } | null = null;
      while (true) {
        const keys = yield* activeKeys(ctx, teakUserId);
        for (const key of keys) {
          yield* revoke(ctx, teakUserId, key.id);
        }
        const hasMore = keys.length === API_KEY_LIST_LIMIT;
        first ??= { hasMore, revokedCount: keys.length };
        if (!hasMore) {
          return first;
        }
      }
    })
  ),
  "apiKeys:rotateUserApiKey": accountWrite(
    Schema.Struct({ keyId: Schema.String }),
    Effect.fn("apiKeys.rotate")(function* (ctx, { keyId }) {
      const { teakUserId } = yield* owner(ctx);
      const existing = (yield* ctx.d1((db) => liveKeys(db, teakUserId))).find(
        (key) => key.id === keyId
      );
      if (!existing) {
        return yield* Effect.fail(failure("API key not found"));
      }
      if (!(existing.status === "active" || existing.status === "disabled")) {
        return yield* Effect.fail(failure("API key cannot be regenerated"));
      }
      const created = yield* mintKey(ctx, teakUserId, existing.name);
      yield* revoke(ctx, teakUserId, keyId);
      return created;
    })
  ),
};
