import { API_KEY_NAME_MAX_LENGTH } from "@teak/convex/shared/apiKeyName";
import { edgeIdentityKeyForToken } from "@teak/files-protocol";
import { z } from "zod";
import {
  API_KEY_ACCESS,
  API_KEY_LIST_LIMIT,
  insertKey,
  listKeysByStatus,
  liveKeys,
  revokeKey,
} from "../../global/apiKeys";
import { insertDispatch } from "../outbox";
import { checkLimit, spendLimit } from "../rateLimits";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  failure,
  requireOwner,
} from "./context";

// Settings' API keys (`apiKeys.ts`): mint, list, revoke, revoke all and
// regenerate, on D1 `api_keys` (src/global/apiKeys.ts). Minting spends the
// owner's `apiKeyCreation` limit in their vault, as Convex's rate limiter
// does. Convex also keeps a validation cache (`apiKeyAuthCache`); teak-api
// reads each key's hash in one indexed D1 read, so it has none, and only the
// edge's own identity cache has to forget a revoked key: that purge waits in
// the vault outbox for phase 13 to send.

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
 * Mints a key once the owner's `apiKeyCreation` limit has a token. Convex
 * spends the token and then refuses a full account, and its refusal undoes
 * the spend; here the vault write commits on its own, so the token is
 * checked first and spent only with the key.
 */
const mintKey = async (
  ctx: AccountContext,
  ownerId: string,
  name: string,
  beforeMint: () => Promise<void> = async () => undefined
) => {
  if (
    !(await ctx.vault((w) => checkLimit(w, "apiKeyCreation", { key: ownerId })))
      .ok
  ) {
    throw failure(KEY_MINTING_LIMITED);
  }
  await beforeMint();
  if (
    !(await ctx.vault((w) => spendLimit(w, "apiKeyCreation", { key: ownerId })))
      .ok
  ) {
    throw failure(KEY_MINTING_LIMITED);
  }
  const created = await insertKey(ctx.global, {
    name,
    now: ctx.now,
    ownerId,
    scopes: [API_KEY_ACCESS],
  });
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
};

/** `revokeComponentKey`: revokes the key, and queues the edge's purge of it. */
const revoke = async (ctx: AccountContext, ownerId: string, keyId: string) => {
  const hash = await revokeKey(ctx.global, { keyId, now: ctx.now, ownerId });
  if (hash) {
    await ctx.vault((w) =>
      insertDispatch(w, {
        kind: "purgeEdgeIdentity",
        key: "purgeEdgeIdentity",
        keys: [edgeIdentityKeyForToken(hash)],
      })
    );
  }
};

export const API_KEY_WRITES: AccountWrites = {
  "apiKeys:createUserApiKey": accountWrite(
    z.strictObject({ name: z.string().optional() }),
    async (ctx, args) => {
      const { teakUserId } = requireOwner(ctx);
      return await mintKey(
        ctx,
        teakUserId,
        cleanApiKeyName(args.name),
        async () => {
          const active = await listKeysByStatus(
            ctx.global,
            teakUserId,
            "active"
          );
          if (active.length >= MAX_ACTIVE_KEYS_PER_OWNER) {
            throw failure(
              "Active API key limit reached. Revoke unused keys first."
            );
          }
        }
      );
    }
  ),
  "apiKeys:revokeUserApiKey": accountWrite(
    z.strictObject({ keyId: z.string() }),
    async (ctx, { keyId }) => {
      const { teakUserId } = requireOwner(ctx);
      await revoke(ctx, teakUserId, keyId);
      return null;
    }
  ),
  // Convex revokes a page of 100 and schedules the next; this revokes every
  // page now and answers as Convex's first page does.
  "apiKeys:revokeAllUserApiKeys": accountWrite(
    z.strictObject({}),
    async (ctx) => {
      const { teakUserId } = requireOwner(ctx);
      let first: { hasMore: boolean; revokedCount: number } | null = null;
      for (;;) {
        const keys = await listKeysByStatus(ctx.global, teakUserId, "active");
        for (const key of keys) {
          await revoke(ctx, teakUserId, key.id);
        }
        const hasMore = keys.length === API_KEY_LIST_LIMIT;
        first ??= { hasMore, revokedCount: keys.length };
        if (!hasMore) {
          return first;
        }
      }
    }
  ),
  "apiKeys:rotateUserApiKey": accountWrite(
    z.strictObject({ keyId: z.string() }),
    async (ctx, { keyId }) => {
      const { teakUserId } = requireOwner(ctx);
      const existing = (await liveKeys(ctx.global, teakUserId)).find(
        (key) => key.id === keyId
      );
      if (!existing) {
        throw failure("API key not found");
      }
      if (!(existing.status === "active" || existing.status === "disabled")) {
        throw failure("API key cannot be regenerated");
      }
      const created = await mintKey(ctx, teakUserId, existing.name);
      await revoke(ctx, teakUserId, keyId);
      return created;
    }
  ),
};
