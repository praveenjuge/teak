import type { Doc } from "@teak/api/appApi/model";
import type { FilesImageRendition } from "@teak/shared/files/images";
import { Effect, Result, Schema } from "effect";
import {
  type AccountWrites,
  accountWrite,
  failure,
  owner,
} from "../../../backend/account/context";
import { imageUrl, objectUrl } from "../../../backend/cards/fileUrls";
import { readOwnCard } from "../../../backend/cards/reads";
import {
  assertReprocessAllowed,
  loadOwnedCard,
  type ReprocessLimitName,
} from "../../../backend/cards/updateCard";
import { DocumentId, ReadError } from "../../../backend/reads/appApi";
import { type AppWrites, appWrite } from "../../../backend/writes/appWrite";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import { queueCardProcessing } from "../../../backend/writes/outbox";
import { checkLimit, spendLimit } from "../../../backend/writes/rateLimits";

// The app functions that start a card over or refresh its media's link
// (`reprocessCard` in `card/updateCard.ts`, `refreshCardMediaUrl` in
// `card/getFileUrl.ts`).

type CardDoc = Doc<"cards">;

const RERUN_AI_LIMIT_MESSAGES: Record<ReprocessLimitName, string> = {
  cardReprocessPerCard:
    "This card is already refreshing. Try again in a minute.",
  cardReprocess:
    "You've refreshed a lot of cards. Wait a minute and try again.",
};

/**
 * `spendCardReprocessLimits`: both buckets are checked before either is
 * spent, so a refusal from the account's budget leaves the card's alone.
 */
const spendCardReprocessLimits = (ctx: WriteContext, cardId: string) => {
  const perCard = { key: cardId };
  const account = { key: ctx.teakUserId };
  const messages = RERUN_AI_LIMIT_MESSAGES;
  assertReprocessAllowed(
    ctx,
    "cardReprocessPerCard",
    checkLimit(ctx, "cardReprocessPerCard", perCard),
    messages
  );
  assertReprocessAllowed(
    ctx,
    "cardReprocess",
    checkLimit(ctx, "cardReprocess", account),
    messages
  );
  assertReprocessAllowed(
    ctx,
    "cardReprocessPerCard",
    spendLimit(ctx, "cardReprocessPerCard", perCard),
    messages
  );
  assertReprocessAllowed(
    ctx,
    "cardReprocess",
    spendLimit(ctx, "cardReprocess", account),
    messages
  );
};

/**
 * `reprocessCardForUserHandler`: Refresh details. The card's AI output is
 * cleared and its run starts over when it is sent, its page fetched again.
 */
export const reprocessCardForUser = (
  ctx: WriteContext,
  cardId: string
): { cardId: string; requestedAt: number } => {
  const card = loadOwnedCard(ctx, cardId);
  if (card.isDeleted) {
    throw refuse(
      "CONFLICT",
      "Restore this card from Trash before refreshing it"
    );
  }
  spendCardReprocessLimits(ctx, cardId);
  queueCardProcessing(ctx, cardId, { refresh: true, reset: true });
  return { cardId, requestedAt: ctx.now };
};

const REPROCESS_REFUSAL_CODES = new Set([
  "CONFLICT",
  "NOT_FOUND",
  "RATE_LIMITED",
]);

/**
 * A refusal the app shows as it is, answered instead of thrown, so the
 * write commits what it did before the refusal (a spent bucket).
 */
const reprocessRefusal = (error: unknown) => {
  if (!(error instanceof ReadError)) {
    return null;
  }
  const data = error.data as {
    code?: unknown;
    message?: unknown;
    retryAt?: unknown;
  } | null;
  if (
    !(
      data &&
      REPROCESS_REFUSAL_CODES.has(String(data.code)) &&
      typeof data.message === "string"
    )
  ) {
    return null;
  }
  return {
    status: "refused" as const,
    code: String(data.code),
    message: data.message,
    ...(typeof data.retryAt === "number" ? { retryAt: data.retryAt } : {}),
  };
};

export const PROCESSING_APP_WRITES: AppWrites = {
  "cards:reprocessCard": appWrite(
    Schema.Struct({ cardId: DocumentId }),
    (ctx, { cardId }) =>
      Result.try(() => ({
        status: "queued" as const,
        ...reprocessCardForUser(ctx, cardId),
      })).pipe(
        Result.getOrElse((error) => {
          const refusal = reprocessRefusal(error);
          if (!refusal) {
            throw error;
          }
          return refusal;
        })
      )
  ),
};

/** `cardOwnsMediaKey`: a key the card shows. */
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

export const PROCESSING_ACCOUNT_WRITES: AccountWrites = {
  /** `refreshCardMediaUrl`: a fresh signed link to one of a card's objects. */
  "cards:refreshCardMediaUrl": accountWrite(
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
        const card = readOwnCard(ctx.read, args.cardId);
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
  ),
};
