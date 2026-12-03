import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  FREE_TIER_LIMIT,
} from "@teak/convex/shared/constants";
import { asc, eq, isNull } from "drizzle-orm";
import { cards, userCardUsage, userCardUsageShards } from "../../vault/schema";
import { refuse, type WriteContext } from "../context";

// The free plan's card count (`card/cardUsage.ts`): a usage row and, once
// sharded, 16 base shards that fill up to the limit and 8 overflow shards
// for Pro. Convex shards the count so parallel saves rarely touch the same
// row; a vault has no such contention, but keeps the rows exactly as Convex
// does, so the copy, the reads and a move back all agree on them.

type UsageDoc = Doc<"userCardUsage">;
type ShardDoc = Doc<"userCardUsageShards">;

const CARD_USAGE_SCAN_LIMIT = FREE_TIER_LIMIT + 1;
const CARD_USAGE_BASE_SHARDS = 16;
const CARD_USAGE_OVERFLOW_SHARDS = 8;
const CARD_USAGE_TOTAL_SHARDS =
  CARD_USAGE_BASE_SHARDS + CARD_USAGE_OVERFLOW_SHARDS;
export const CARD_USAGE_SHARD_VERSION = 1;

const cardLimitReached = () =>
  refuse(
    CARD_ERROR_CODES.CARD_LIMIT_REACHED,
    CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED
  );

const getCardUsage = (ctx: WriteContext): UsageDoc | null => {
  const rows = ctx.docs.decode<UsageDoc>(
    userCardUsage,
    ctx.docs
      .select(userCardUsage)
      .where(eq(userCardUsage.userId, ctx.teakUserId))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

const shardRows = (ctx: WriteContext, limit: number): ShardDoc[] =>
  ctx.docs.decode<ShardDoc>(
    userCardUsageShards,
    ctx.docs
      .select(userCardUsageShards)
      .where(eq(userCardUsageShards.userId, ctx.teakUserId))
      .orderBy(
        asc(userCardUsageShards.shard),
        asc(userCardUsageShards.creationTime)
      )
      .limit(limit)
      .values()
  );

const getRequiredShard = (ctx: WriteContext, shard: number): ShardDoc => {
  const rows = ctx.docs
    .decode<ShardDoc>(
      userCardUsageShards,
      ctx.docs
        .select(userCardUsageShards)
        .where(eq(userCardUsageShards.shard, shard))
        .limit(2)
        .values()
    )
    .filter((row) => row.userId === ctx.teakUserId);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [row] = rows;
  if (!row) {
    throw new Error(`Card usage shard ${shard} is missing for user`);
  }
  return row;
};

/** Up to `limit` of the user's cards outside Trash. */
const activeCards = (ctx: WriteContext, limit: number) =>
  ctx.vault
    .select({ id: cards.id })
    .from(cards)
    .where(isNull(cards.isDeleted))
    .orderBy(asc(cards.savedAt), asc(cards.creationTime))
    .limit(limit)
    .all();

const writeShardDistribution = (ctx: WriteContext, activeCardCount: number) => {
  const cappedCount = Math.min(activeCardCount, FREE_TIER_LIMIT);
  const overflowCount = Math.max(0, activeCardCount - FREE_TIER_LIMIT);
  for (let shard = 0; shard < CARD_USAGE_TOTAL_SHARDS; shard += 1) {
    const isOverflow = shard >= CARD_USAGE_BASE_SHARDS;
    const relativeShard = isOverflow ? shard - CARD_USAGE_BASE_SHARDS : shard;
    const count = isOverflow ? overflowCount : cappedCount;
    const shardCountForTier = isOverflow
      ? CARD_USAGE_OVERFLOW_SHARDS
      : CARD_USAGE_BASE_SHARDS;
    const shardCount =
      Math.floor(count / shardCountForTier) +
      (relativeShard < count % shardCountForTier ? 1 : 0);
    ctx.docs.insert(userCardUsageShards, {
      userId: ctx.teakUserId,
      shard,
      activeCardCount: shardCount,
      updatedAt: ctx.now,
    });
  }
};

const initializeCardUsageShards = (
  ctx: WriteContext,
  usage: UsageDoc,
  options: { allowInexact?: boolean } = {}
): boolean => {
  const existingShards = shardRows(ctx, CARD_USAGE_TOTAL_SHARDS + 1);
  if (usage.shardVersion === CARD_USAGE_SHARD_VERSION) {
    const shardNumbers = new Set(existingShards.map((shard) => shard.shard));
    if (
      existingShards.length !== CARD_USAGE_TOTAL_SHARDS ||
      shardNumbers.size !== CARD_USAGE_TOTAL_SHARDS ||
      [...shardNumbers].some(
        (shard) => shard < 0 || shard >= CARD_USAGE_TOTAL_SHARDS
      )
    ) {
      throw new Error("Card usage shard set is incomplete");
    }
    return false;
  }
  if (usage.shardVersion !== undefined || usage.shardedAt !== undefined) {
    throw new Error("Card usage shard version is unsupported");
  }
  if (!(usage.isCountExact || options.allowInexact)) {
    throw new Error("Card usage must be exact before sharding");
  }
  for (const existingShard of existingShards) {
    ctx.docs.delete(userCardUsageShards, existingShard._id);
  }
  writeShardDistribution(ctx, usage.activeCardCount);
  ctx.docs.patch(userCardUsage, usage._id, {
    shardVersion: CARD_USAGE_SHARD_VERSION,
    shardedAt: ctx.now,
    updatedAt: ctx.now,
  });
  return true;
};

const reconcileInexactShards = (ctx: WriteContext, usage: UsageDoc) => {
  const remaining = activeCards(ctx, FREE_TIER_LIMIT);
  if (remaining.length >= FREE_TIER_LIMIT) {
    throw cardLimitReached();
  }
  for (const existingShard of shardRows(ctx, CARD_USAGE_TOTAL_SHARDS + 1)) {
    ctx.docs.delete(userCardUsageShards, existingShard._id);
  }
  writeShardDistribution(ctx, remaining.length);
  ctx.docs.patch(userCardUsage, usage._id, {
    activeCardCount: remaining.length,
    isCountExact: true,
    isSaturated: remaining.length >= FREE_TIER_LIMIT,
    shardVersion: CARD_USAGE_SHARD_VERSION,
    shardedAt: ctx.now,
    updatedAt: ctx.now,
  });
};

const shardForCard = (cardId: string) => {
  let hash = 0;
  for (const character of cardId) {
    hash = (hash * 31 + character.charCodeAt(0)) % 2_147_483_647;
  }
  return hash;
};

const baseShardCapacity = (shard: number) =>
  Math.floor(FREE_TIER_LIMIT / CARD_USAGE_BASE_SHARDS) +
  (shard < FREE_TIER_LIMIT % CARD_USAGE_BASE_SHARDS ? 1 : 0);

const incrementShardedUsage = (
  ctx: WriteContext,
  cardId: string,
  hasPremium: boolean
) => {
  if (!hasPremium) {
    const sumShards = (first: number, count: number) =>
      Array.from({ length: count }, (_, offset) =>
        getRequiredShard(ctx, first + offset)
      ).reduce((sum, shard) => sum + shard.activeCardCount, 0);
    const overflowActiveCardCount = sumShards(
      CARD_USAGE_BASE_SHARDS,
      CARD_USAGE_OVERFLOW_SHARDS
    );
    if (overflowActiveCardCount > 0) {
      const activeCardCount =
        overflowActiveCardCount + sumShards(0, CARD_USAGE_BASE_SHARDS);
      if (activeCardCount >= FREE_TIER_LIMIT) {
        throw cardLimitReached();
      }
    }
  }

  const start = shardForCard(cardId) % CARD_USAGE_BASE_SHARDS;
  for (let offset = 0; offset < CARD_USAGE_BASE_SHARDS; offset += 1) {
    const shard = (start + offset) % CARD_USAGE_BASE_SHARDS;
    const usage = getRequiredShard(ctx, shard);
    if (usage.activeCardCount < baseShardCapacity(shard)) {
      ctx.docs.patch(userCardUsageShards, usage._id, {
        activeCardCount: usage.activeCardCount + 1,
        updatedAt: ctx.now,
      });
      return;
    }
  }

  if (!hasPremium) {
    throw cardLimitReached();
  }
  const overflowShard =
    CARD_USAGE_BASE_SHARDS +
    (shardForCard(cardId) % CARD_USAGE_OVERFLOW_SHARDS);
  const overflow = getRequiredShard(ctx, overflowShard);
  ctx.docs.patch(userCardUsageShards, overflow._id, {
    activeCardCount: overflow.activeCardCount + 1,
    updatedAt: ctx.now,
  });
};

const decrementShardedUsage = (ctx: WriteContext, cardId: string) => {
  const start = shardForCard(cardId);
  for (let offset = 0; offset < CARD_USAGE_OVERFLOW_SHARDS; offset += 1) {
    const shard =
      CARD_USAGE_BASE_SHARDS + ((start + offset) % CARD_USAGE_OVERFLOW_SHARDS);
    const usage = getRequiredShard(ctx, shard);
    if (usage.activeCardCount > 0) {
      ctx.docs.patch(userCardUsageShards, usage._id, {
        activeCardCount: usage.activeCardCount - 1,
        updatedAt: ctx.now,
      });
      return;
    }
  }
  for (let offset = 0; offset < CARD_USAGE_BASE_SHARDS; offset += 1) {
    const shard = (start + offset) % CARD_USAGE_BASE_SHARDS;
    const usage = getRequiredShard(ctx, shard);
    if (usage.activeCardCount > 0) {
      ctx.docs.patch(userCardUsageShards, usage._id, {
        activeCardCount: usage.activeCardCount - 1,
        updatedAt: ctx.now,
      });
      return;
    }
  }
};

const getOrInitializeCardUsage = (ctx: WriteContext): UsageDoc => {
  const existing = getCardUsage(ctx);
  if (existing) {
    return existing;
  }
  const active = activeCards(ctx, CARD_USAGE_SCAN_LIMIT);
  const id = ctx.docs.insert(userCardUsage, {
    userId: ctx.teakUserId,
    activeCardCount: active.length,
    isCountExact: active.length < CARD_USAGE_SCAN_LIMIT,
    isSaturated: active.length >= FREE_TIER_LIMIT,
    updatedAt: ctx.now,
  });
  const initialized = ctx.docs.get<UsageDoc>(userCardUsage, id);
  if (!initialized) {
    throw new Error("Failed to initialize card usage");
  }
  return initialized;
};

/** `ensureCardUsageShards`: before a card is counted; refuses at the limit. */
export const ensureCardUsageShards = (
  ctx: WriteContext,
  hasPremium: boolean
) => {
  const usage = getOrInitializeCardUsage(ctx);
  if (usage.shardVersion === CARD_USAGE_SHARD_VERSION) {
    if (!(hasPremium || usage.isCountExact)) {
      reconcileInexactShards(ctx, usage);
    }
    return;
  }
  if (
    !hasPremium &&
    (usage.isSaturated ||
      !usage.isCountExact ||
      usage.activeCardCount >= FREE_TIER_LIMIT)
  ) {
    throw cardLimitReached();
  }
  initializeCardUsageShards(ctx, usage, { allowInexact: hasPremium });
};

/** `ensureCardUsageShardsForRemoval`: before a card stops counting. */
export const ensureCardUsageShardsForRemoval = (ctx: WriteContext) => {
  const usage = getOrInitializeCardUsage(ctx);
  if (usage.shardVersion !== CARD_USAGE_SHARD_VERSION && usage.isCountExact) {
    initializeCardUsageShards(ctx, usage);
  }
};

/** `recordActiveCardCreated`: one more card counts toward the plan. */
export const recordActiveCardCreated = (
  ctx: WriteContext,
  cardId: string,
  options: { hasPremium?: boolean } = {}
) => {
  const usage = getCardUsage(ctx);
  if (usage?.shardVersion === CARD_USAGE_SHARD_VERSION) {
    incrementShardedUsage(ctx, cardId, options.hasPremium ?? false);
    return;
  }
  throw new Error("Card usage shards must be initialized before card creation");
};

/** `recordActiveCardRemoved`: one card fewer counts toward the plan. */
export const recordActiveCardRemoved = (ctx: WriteContext, cardId: string) => {
  const usage = getCardUsage(ctx);
  if (usage?.shardVersion === CARD_USAGE_SHARD_VERSION) {
    decrementShardedUsage(ctx, cardId);
    return;
  }
  const initializedUsage = usage ?? getOrInitializeCardUsage(ctx);
  if (initializedUsage.isCountExact ?? !initializedUsage.isSaturated) {
    const nextCount = Math.max(0, initializedUsage.activeCardCount - 1);
    ctx.docs.patch(userCardUsage, initializedUsage._id, {
      activeCardCount: nextCount,
      isCountExact: true,
      isSaturated: nextCount >= FREE_TIER_LIMIT,
      updatedAt: ctx.now,
    });
    return;
  }
  const remaining = activeCards(ctx, CARD_USAGE_SCAN_LIMIT);
  ctx.docs.patch(userCardUsage, initializedUsage._id, {
    activeCardCount: remaining.length,
    isCountExact: remaining.length < CARD_USAGE_SCAN_LIMIT,
    isSaturated: remaining.length >= FREE_TIER_LIMIT,
    updatedAt: ctx.now,
  });
};
