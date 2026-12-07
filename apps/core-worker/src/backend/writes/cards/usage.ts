import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  FREE_TIER_LIMIT,
} from "@teak/shared/constants";
import type { Doc } from "@teak/shared/model";
import { and, count, isNull, ne } from "drizzle-orm";
import { cards, userCardUsage } from "../../vault/schema";
import { refuse, type WriteContext } from "../context";

// The free plan's card count: one `userCardUsage` row holding how many cards
// are out of Trash. A vault runs one write at a time, so one row takes every
// change. A vault without the row yet counts its cards when it first needs it.

type UsageDoc = Doc<"userCardUsage">;

const cardLimitReached = () =>
  refuse(
    CARD_ERROR_CODES.CARD_LIMIT_REACHED,
    CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED
  );

const usageRow = (ctx: WriteContext): UsageDoc | null => {
  const rows = ctx.docs.decode<UsageDoc>(
    userCardUsage,
    ctx.docs.select(userCardUsage).limit(2).values()
  );
  if (rows.length > 1) {
    throw new Error("More than one card usage row");
  }
  return rows[0] ?? null;
};

/** Cards out of Trash, leaving out `exceptId`. */
const countActiveCards = (ctx: WriteContext, exceptId?: string): number =>
  ctx.vault
    .select({ n: count() })
    .from(cards)
    .where(
      and(
        isNull(cards.isDeleted),
        exceptId === undefined ? undefined : ne(cards.id, exceptId)
      )
    )
    .get()?.n ?? 0;

const storeCount = (
  ctx: WriteContext,
  row: UsageDoc | null,
  activeCardCount: number
) => {
  if (row) {
    ctx.docs.patch(userCardUsage, row._id, {
      activeCardCount,
      updatedAt: ctx.now,
    });
    return;
  }
  ctx.docs.insert(userCardUsage, {
    userId: ctx.teakUserId,
    activeCardCount,
    updatedAt: ctx.now,
  });
};

/**
 * Before a card starts counting: refuses once the free plan is full, so the
 * write stops before it does any work.
 */
export const assertCardCapacity = (ctx: WriteContext, hasPremium: boolean) => {
  if (hasPremium) {
    return;
  }
  const active = usageRow(ctx)?.activeCardCount ?? countActiveCards(ctx);
  if (active >= FREE_TIER_LIMIT) {
    throw cardLimitReached();
  }
};

/**
 * One more card counts toward the plan: a new card or one back from Trash.
 * Refuses on a full free plan.
 */
export const recordActiveCardCreated = (
  ctx: WriteContext,
  cardId: string,
  options: { hasPremium?: boolean } = {}
) => {
  const row = usageRow(ctx);
  const before = row?.activeCardCount ?? countActiveCards(ctx, cardId);
  if (!options.hasPremium && before >= FREE_TIER_LIMIT) {
    throw cardLimitReached();
  }
  storeCount(ctx, row, before + 1);
};

/** One card fewer counts toward the plan: moved to Trash or deleted. */
export const recordActiveCardRemoved = (ctx: WriteContext, cardId: string) => {
  const row = usageRow(ctx);
  const before = row?.activeCardCount ?? countActiveCards(ctx, cardId) + 1;
  storeCount(ctx, row, Math.max(0, before - 1));
};
