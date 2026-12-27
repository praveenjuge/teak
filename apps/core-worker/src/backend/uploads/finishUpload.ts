import type { CardCreationSource } from "@teak/shared/analytics";
import type { CardType } from "@teak/shared/constants";
import { Effect } from "effect";
import { errorMessage } from "../../errors";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { finalizeUpload } from "./finalize";
import { readPendingCard } from "./pendingCards";

/**
 * What came of making the card of a file that has landed. `made`: its card,
 * from this call or an earlier one. `failed`: the file can't become a card,
 * or not yet, so it is worth another try later. `none`: the upload sent no
 * card, so the app makes it (POST /v1/cards).
 */
export interface FinishedUpload {
  cardId?: string;
  outcome: "failed" | "made" | "none";
}

/**
 * Makes the card of a file that has landed at `sourceKey`, from what its
 * upload said it becomes. Safe to call again, and beside the app's own
 * POST /v1/cards.
 */
export const finishPendingUpload = Effect.fn("uploads.finishPending")(
  function* (bg: BackgroundContext, sourceKey: string) {
    const pending = yield* bg.writing((ctx) => readPendingCard(ctx, sourceKey));
    if (!pending) {
      return { outcome: "none" } as FinishedUpload;
    }
    const { card } = pending;
    const { cardId } = yield* finalizeUpload(bg, {
      additionalMetadata: card.fileFacts,
      cardType: card.cardType as CardType | undefined,
      content: card.content,
      fileKey: sourceKey,
      fileName: pending.fileName,
      fileSize: pending.fileSize,
      fileType: pending.fileType,
      notes: card.notes,
      source: pending.source as CardCreationSource,
      tags: card.tags ? [...card.tags] : undefined,
    });
    return { cardId, outcome: "made" } as FinishedUpload;
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("[uploads] the card of a landed file wasn't made").pipe(
      Effect.annotateLogs({ error: errorMessage(thrownBy(cause)) }),
      Effect.as<FinishedUpload>({ outcome: "failed" })
    )
  )
);
