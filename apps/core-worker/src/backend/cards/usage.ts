import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  FREE_TIER_LIMIT,
} from "@teak/shared/constants";
import { and, count, isNull, ne } from "drizzle-orm";
import { cards } from "../vault/schema";
import { refuse, type WriteContext } from "../writes/context";

// The free plan's card count: the cards out of Trash, counted
// (`cards_deleted_saved`). A vault runs one write at a time, so the count
// can't race another write.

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

/**
 * Refuses once the free plan is full: before a card starts counting, or
 * as one does (a new card or one back from Trash, left out as `cardId`).
 */
export const assertCardCapacity = (
  ctx: WriteContext,
  hasPremium: boolean | undefined,
  cardId?: string
) => {
  if (hasPremium) {
    return;
  }
  if (countActiveCards(ctx, cardId) >= FREE_TIER_LIMIT) {
    throw refuse(
      CARD_ERROR_CODES.CARD_LIMIT_REACHED,
      CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED
    );
  }
};
