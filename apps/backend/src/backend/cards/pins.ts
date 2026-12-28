import {
  MAX_PINNED_CARDS,
  PIN_ERROR_CODES,
  PIN_ERROR_MESSAGES,
} from "@teak/shared/cards/pins";
import { isCardHidden } from "@teak/shared/cards/tags";
import { Effect } from "effect";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import { appError, refuse, type WriteContext } from "../writes/context";

type CardDoc = Doc<"cards">;

export const readPinnedCards = (ctx: WriteContext): Effect.Effect<CardDoc[]> =>
  ctx.docs.all<CardDoc>(
    cards,
    ctx.docs
      .sql`WHERE pin_position >= ${Number.NEGATIVE_INFINITY} ORDER BY pin_position, creation_time LIMIT ${MAX_PINNED_CARDS + 1}`
  );

export const setCardPinned = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  pinned: boolean
): Effect.fn.Return<{ changed: boolean }, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }
  if ((card.pinPosition !== undefined) === pinned) {
    return { changed: false };
  }
  if (!pinned) {
    yield* ctx.docs.patch(cards, cardId, {
      pinPosition: undefined,
      updatedAt: ctx.now,
    });
    return { changed: true };
  }
  if (card.isDeleted || card.isArchived) {
    return yield* Effect.fail(refuse("CONFLICT", PIN_ERROR_MESSAGES.ARCHIVED));
  }
  const pins = yield* readPinnedCards(ctx);
  if (pins.length >= MAX_PINNED_CARDS) {
    return yield* Effect.fail(
      appError({
        code: PIN_ERROR_CODES.PIN_LIMIT_REACHED,
        message: PIN_ERROR_MESSAGES.PIN_LIMIT_REACHED,
        limit: MAX_PINNED_CARDS,
      })
    );
  }
  const first = pins[0]?.pinPosition;
  yield* ctx.docs.patch(cards, cardId, {
    pinPosition: first === undefined ? 0 : first - 1,
    updatedAt: ctx.now,
  });
  return { changed: true };
});

/**
 * `reorderPinnedCardsForUser`: `cardIds` names every visible pin exactly
 * once, so a stale list can't drop or revive one. Hidden pins may be left
 * out and keep their order after the named ones.
 */
export const reorderPinnedCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardIds: readonly string[]
): Effect.fn.Return<CardDoc[], ReadError> {
  const pins = yield* readPinnedCards(ctx);
  const byId = new Map<string, CardDoc>(pins.map((card) => [card.id, card]));
  const unique = new Set(cardIds);
  if (
    unique.size !== cardIds.length ||
    cardIds.some((id) => !byId.has(id)) ||
    pins.some((card) => !(isCardHidden(card) || unique.has(card.id as string)))
  ) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", PIN_ERROR_MESSAGES.ORDER_MISMATCH)
    );
  }
  const order = [
    ...cardIds,
    ...pins.map((card) => card.id as string).filter((id) => !unique.has(id)),
  ];
  const ordered: CardDoc[] = [];
  for (const [index, id] of order.entries()) {
    const card = byId.get(id) as CardDoc;
    if (card.pinPosition !== index) {
      yield* ctx.docs.patch(cards, card.id, {
        pinPosition: index,
        updatedAt: ctx.now,
      });
    }
    ordered.push({ ...card, pinPosition: index });
  }
  return ordered;
});
