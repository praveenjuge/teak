import type { Doc } from "@teak/api/appApi/model";
import { randomBytes, runCryptoSync } from "../../services/crypto";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { Fields } from "../writes/store";
import { changedDerivedFields, deriveCardFields } from "./derived";
import { CARD_CHANGE_FIELDS, onCardChanged } from "./onCardChanged";
import { assertCardCapacity } from "./usage";

// `card/cardWrites.ts`: every write to a card that changes what it shows or
// where it's found goes through `insertCard` or `patchCard`, which keep its
// derived fields, `savedAt` and `shuffleKey` set and run `onCardChanged` in
// the same transaction. Moving a card to or out of Trash and deleting it for
// good keep the free plan's count themselves (`updateCard.ts`,
// `deleteCard.ts`).

type CardDoc = Doc<"cards">;

/** A card patch: a field set to `undefined` is removed. */
export type CardPatch = Partial<Omit<CardDoc, "_id" | "_creationTime">>;

export type NewCard = Omit<
  CardDoc,
  | "_id"
  | "_creationTime"
  | "aiPending"
  | "isHidden"
  | "urlHost"
  | "urlKey"
  | "savedAt"
  | "shuffleKey"
> & {
  savedAt?: number;
  shuffleKey?: number;
};

/** `newShuffleKey`: a card's place in a shuffled library, in [0, 1). */
const newShuffleKey = (): number =>
  new DataView(runCryptoSync(randomBytes(4)).buffer).getUint32(0) / 2 ** 32;

/**
 * `insertCard`: stores a card, counts it toward the free plan unless it is in
 * Trash, and runs the hook. A refusal at the limit leaves nothing behind:
 * the write (or the bulk item's savepoint) rolls back. `finish` adds fields
 * that need the card's id (an import's folders) before the hook runs.
 */
export const insertCard = (
  ctx: WriteContext,
  card: NewCard,
  options: {
    finish?: (card: CardDoc) => CardPatch | undefined;
    hasPremium?: boolean;
  } = {}
): string => {
  const full = {
    ...card,
    savedAt: card.savedAt ?? card.createdAt,
    shuffleKey: card.shuffleKey ?? newShuffleKey(),
  };
  const cardId = ctx.docs.insert(cards, {
    ...full,
    ...deriveCardFields(full),
  } as Fields);
  if (!card.isDeleted) {
    assertCardCapacity(ctx, options.hasPremium, cardId);
  }
  if (options.finish) {
    const inserted = ctx.docs.get<CardDoc>(cards, cardId) as CardDoc;
    const extra = options.finish(inserted);
    if (extra && Object.keys(extra).length > 0) {
      ctx.docs.patch(cards, cardId, {
        ...extra,
        ...changedDerivedFields(
          inserted,
          deriveCardFields({ ...inserted, ...extra })
        ),
      } as Fields);
    }
  }
  onCardChanged(ctx, cardId);
  return cardId;
};

/**
 * `patchCard`: patches a card with its derived fields kept in step, and runs
 * the hook when the patch touches a field it reads. False when an account
 * deletion owns the card's rows and nothing was written.
 */
export const patchCard = (
  ctx: WriteContext,
  cardId: string,
  value: CardPatch
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (card && ctx.account.deleting) {
    return false;
  }
  ctx.docs.patch(cards, cardId, {
    ...value,
    ...(card
      ? changedDerivedFields(card, deriveCardFields({ ...card, ...value }))
      : {}),
  } as Fields);
  if (Object.keys(value).some((field) => CARD_CHANGE_FIELDS.has(field))) {
    onCardChanged(ctx, cardId, card ?? undefined);
  }
  return true;
};
