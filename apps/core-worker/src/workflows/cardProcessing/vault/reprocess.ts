import type { Doc } from "@teak/api/appApi/model";
import type { FilesImageRendition } from "@teak/shared/files/images";
import { isFileUnreadable } from "@teak/shared/processingStatus";
import { Effect, Schema } from "effect";
import { accountWrite, failure, owner } from "../../../backend/account/context";
import { imageUrl, objectUrl } from "../../../backend/cards/fileUrls";
import { readOwnCard } from "../../../backend/cards/reads";
import {
  assertReprocessAllowed,
  loadOwnedCard,
  type ReprocessLimitName,
} from "../../../backend/cards/updateCard";
import { DocumentId, type ReadError } from "../../../backend/reads/appApi";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import { queueCardProcessing } from "../../../backend/writes/outbox";
import { checkLimit, spendLimit } from "../../../backend/writes/rateLimits";

type CardDoc = Doc<"cards">;

const RERUN_AI_LIMIT_MESSAGES: Record<ReprocessLimitName, string> = {
  cardReprocessPerCard:
    "This card is already refreshing. Try again in a minute.",
  cardReprocess:
    "You've refreshed a lot of cards. Wait a minute and try again.",
};

const spendCardReprocessLimits = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const perCard = { key: cardId };
  const account = { key: ctx.teakUserId };
  const messages = RERUN_AI_LIMIT_MESSAGES;
  yield* assertReprocessAllowed(
    ctx,
    "cardReprocessPerCard",
    yield* checkLimit(ctx, "cardReprocessPerCard", perCard),
    messages
  );
  yield* assertReprocessAllowed(
    ctx,
    "cardReprocess",
    yield* checkLimit(ctx, "cardReprocess", account),
    messages
  );
  yield* assertReprocessAllowed(
    ctx,
    "cardReprocessPerCard",
    yield* spendLimit(ctx, "cardReprocessPerCard", perCard),
    messages
  );
  yield* assertReprocessAllowed(
    ctx,
    "cardReprocess",
    yield* spendLimit(ctx, "cardReprocess", account),
    messages
  );
});

export const reprocessCardForUser = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<{ cardId: string; requestedAt: number }, ReadError> {
  const card = yield* loadOwnedCard(ctx, cardId);
  if (card.isDeleted) {
    return yield* Effect.fail(
      refuse("CONFLICT", "Restore this card from Trash before refreshing it")
    );
  }
  if (isFileUnreadable(card.processingStatus)) {
    return yield* Effect.fail(
      refuse(
        "CONFLICT",
        "This card's file couldn't be read. Upload the file again"
      )
    );
  }
  yield* spendCardReprocessLimits(ctx, cardId);
  yield* queueCardProcessing(ctx, cardId, { refresh: true, reset: true });
  return { cardId, requestedAt: ctx.now };
});

const cardOwnsMediaKey = (card: CardDoc, key: string): boolean => {
  const preview = card.metadata?.linkPreview;
  return (
    card.fileKey === key ||
    card.thumbnailKey === key ||
    card.scrubKey === key ||
    card.thumbnailOverride?.storageKey === key ||
    preview?.screenshotStorageKey === key ||
    preview?.imageStorageKey === key ||
    (card.article?.status === "ready" &&
      card.article.imageKeys.includes(key)) ||
    Boolean(
      preview?.media?.some(
        (item) => item.storageKey === key || item.posterStorageKey === key
      )
    )
  );
};

/** `refreshCardMediaUrl`: a fresh signed link to one of a card's objects. */
export const refreshCardMediaUrl = accountWrite(
  Schema.Struct({
    key: Schema.String,
    cardId: DocumentId,
    rendition: Schema.Literals(["tiny", "compact", "grid", "detail"]).pipe(
      Schema.optional
    ),
  }),
  (ctx, args) =>
    Effect.gen(function* () {
      yield* owner(ctx);
      const card = yield* readOwnCard(ctx.read, args.cardId);
      if (!card) {
        return yield* Effect.fail(failure("Unauthorized media refresh"));
      }
      if (!cardOwnsMediaKey(card, args.key)) {
        return yield* Effect.fail(
          failure("File does not belong to the specified card")
        );
      }
      const fileName =
        card.fileKey === args.key
          ? (card.fileMetadata?.fileName ?? null)
          : null;
      const url = args.rendition
        ? yield* imageUrl(
            ctx.env,
            args.key,
            args.rendition as FilesImageRendition
          )
        : yield* objectUrl(ctx.env, args.key, fileName);
      if (!url) {
        return yield* Effect.fail(failure("Media URL unavailable"));
      }
      return { url };
    })
);
