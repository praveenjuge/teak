import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  MAX_PINNED_CARDS,
  PIN_ERROR_CODES,
  PIN_ERROR_MESSAGES,
} from "@teak/convex/shared/pins";
import { isCardHidden } from "@teak/convex/shared/tags";
import { asc, gte } from "drizzle-orm";
import { cards } from "../../vault/schema";
import { convexError, refuse, type WriteContext } from "../context";

// `card/pins.ts`: pinning a card to the top of the library, and the order of
// the pins. Archiving or trashing a card unpins it, so every pin is an active
// card.

type CardDoc = Doc<"cards">;

/** `readPinnedCards`: the pins, first to last, at most one past the cap. */
export const readPinnedCards = (ctx: WriteContext): CardDoc[] =>
  ctx.docs.decode<CardDoc>(
    cards,
    ctx.docs
      .select(cards)
      .where(gte(cards.pinPosition, Number.NEGATIVE_INFINITY))
      .orderBy(asc(cards.pinPosition), asc(cards.creationTime))
      .limit(MAX_PINNED_CARDS + 1)
      .values()
  );

/** `setCardPinnedForUser`. */
export const setCardPinned = (
  ctx: WriteContext,
  cardId: string,
  pinned: boolean
): { changed: boolean } => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  if ((card.pinPosition !== undefined) === pinned) {
    return { changed: false };
  }
  if (!pinned) {
    ctx.docs.patch(cards, cardId, {
      pinPosition: undefined,
      updatedAt: ctx.now,
    });
    return { changed: true };
  }
  if (card.isDeleted || card.isArchived) {
    throw refuse("CONFLICT", PIN_ERROR_MESSAGES.ARCHIVED);
  }
  const pins = readPinnedCards(ctx);
  if (pins.length >= MAX_PINNED_CARDS) {
    throw convexError({
      code: PIN_ERROR_CODES.PIN_LIMIT_REACHED,
      message: PIN_ERROR_MESSAGES.PIN_LIMIT_REACHED,
      limit: MAX_PINNED_CARDS,
    });
  }
  const first = pins[0]?.pinPosition;
  ctx.docs.patch(cards, cardId, {
    pinPosition: first === undefined ? 0 : first - 1,
    updatedAt: ctx.now,
  });
  return { changed: true };
};

/**
 * `reorderPinnedCardsForUser`: `cardIds` names every visible pin exactly
 * once, so a stale list can't drop or revive one. Hidden pins may be left
 * out and keep their order after the named ones.
 */
export const reorderPinnedCards = (
  ctx: WriteContext,
  cardIds: readonly string[]
): CardDoc[] => {
  const pins = readPinnedCards(ctx);
  const byId = new Map<string, CardDoc>(pins.map((card) => [card._id, card]));
  const unique = new Set(cardIds);
  if (
    unique.size !== cardIds.length ||
    cardIds.some((id) => !byId.has(id)) ||
    pins.some((card) => !(isCardHidden(card) || unique.has(card._id as string)))
  ) {
    throw refuse("INVALID_INPUT", PIN_ERROR_MESSAGES.ORDER_MISMATCH);
  }
  const order = [
    ...cardIds,
    ...pins.map((card) => card._id as string).filter((id) => !unique.has(id)),
  ];
  const ordered: CardDoc[] = [];
  for (const [index, id] of order.entries()) {
    const card = byId.get(id) as CardDoc;
    if (card.pinPosition !== index) {
      ctx.docs.patch(cards, card._id, {
        pinPosition: index,
        updatedAt: ctx.now,
      });
    }
    ordered.push({ ...card, pinPosition: index });
  }
  return ordered;
};
