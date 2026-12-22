import type { Doc } from "@teak/api/appApi/model";
import { Effect } from "effect";
import { randomBytes, runCryptoSync } from "../../services/crypto";
import type { ReadError } from "../reads/appApi";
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

const newShuffleKey = (): number =>
  new DataView(runCryptoSync(randomBytes(4)).buffer).getUint32(0) / 2 ** 32;

export const insertCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: NewCard,
  options: {
    finish?: (card: CardDoc) => Effect.Effect<CardPatch | undefined, ReadError>;
    hasPremium?: boolean;
  } = {}
): Effect.fn.Return<string, ReadError> {
  const full = {
    ...card,
    savedAt: card.savedAt ?? card.createdAt,
    shuffleKey: card.shuffleKey ?? newShuffleKey(),
  };
  const cardId = yield* ctx.docs.insert(cards, {
    ...full,
    ...deriveCardFields(full),
  } as Fields);
  if (!card.isDeleted) {
    yield* assertCardCapacity(ctx, options.hasPremium, cardId);
  }
  if (options.finish) {
    const inserted = (yield* ctx.docs.get<CardDoc>(cards, cardId)) as CardDoc;
    const extra = yield* options.finish(inserted);
    if (extra && Object.keys(extra).length > 0) {
      yield* ctx.docs.patch(cards, cardId, {
        ...extra,
        ...changedDerivedFields(
          inserted,
          deriveCardFields({ ...inserted, ...extra })
        ),
      } as Fields);
    }
  }
  yield* onCardChanged(ctx, cardId);
  return cardId;
});

export const patchCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  value: CardPatch
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (card && ctx.account.deleting) {
    return false;
  }
  yield* ctx.docs.patch(cards, cardId, {
    ...value,
    ...(card
      ? changedDerivedFields(card, deriveCardFields({ ...card, ...value }))
      : {}),
  } as Fields);
  if (Object.keys(value).some((field) => CARD_CHANGE_FIELDS.has(field))) {
    yield* onCardChanged(ctx, cardId, card ?? undefined);
  }
  return true;
});
