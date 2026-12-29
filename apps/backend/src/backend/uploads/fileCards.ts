import type { CardCreationSource } from "@teak/shared/telemetry/analytics";
import type { CardType } from "@teak/shared/constants";
import { CARD_RUN_STAGES } from "@teak/shared/files/cardProcessing";
import { isMarkdownFileName } from "@teak/shared/text/markdown";
import { FILE_UNREADABLE } from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { markUnfinishedCardStagesFailed } from "../../workflows/cardProcessing/vault/lifecycle";
import { warmPicture } from "../../files/cachedReads";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { type DispatchRow, registerDispatchKind } from "../background/dispatch";
import { patchCard } from "../cards/cardWrites";
import type { Doc } from "../documents/model";
import { cards } from "../vault/schema";
import { errorCode, type WriteContext } from "../writes/context";
import { insertDispatch, queueCardProcessing } from "../writes/outbox";
import {
  awaitsFile,
  consumeUploadSession,
  createUploadedCard,
  deleteStoredObject,
  type FinalizeArgs,
  storeUploadedFile,
  uploadedFileFields,
} from "./finalize";
import {
  markUploadCardMade,
  type PendingCardDoc,
  pendingCardNow,
  readPendingCard,
} from "./pendingCards";

// A landed file's card is made at once, without its file, so an upload isn't
// kept waiting for a copy and a decode (about a second). The vault then checks
// and stores the file from its outbox, which retries; one that can't be read
// marks the card failed (`FILE_UNREADABLE`).

type CardDoc = Doc<"cards">;

interface StoreCardFileParams {
  cardId: string;
  sourceKey: string;
}

/** Markdown is the card's own text, so its card waits to be read. */
export const isMadeAtOnce = (fileName: string): boolean =>
  !isMarkdownFileName(fileName);

export const finalizeArgsOf = ({
  card,
  ...file
}: PendingCardDoc): FinalizeArgs => ({
  additionalMetadata: card.fileFacts,
  cardType: card.cardType as CardType | undefined,
  content: card.content,
  fileKey: file.sourceKey,
  fileName: file.fileName,
  fileSize: file.fileSize,
  fileType: file.fileType,
  notes: card.notes,
  source: file.source as CardCreationSource,
  tags: card.tags ? [...card.tags] : undefined,
});

const queueCardFile = (ctx: WriteContext, params: StoreCardFileParams) =>
  insertDispatch(ctx, {
    cardId: params.cardId,
    key: `file:${params.cardId}`,
    kind: "storeCardFile",
    params,
  });

/** The card of the file at `sourceKey`, with the file still to be stored. */
export const makeCardAtOnce = Effect.fn("uploads.makeCardAtOnce")(
  (bg: BackgroundContext, sourceKey: string) =>
    bg.writing(
      Effect.fnUntraced(function* (ctx) {
        const pending = yield* readPendingCard(ctx, sourceKey);
        if (!pending) {
          return yield* Effect.die(new Error("upload_card_forgotten"));
        }
        if (pending.cardId) {
          return pending.cardId as string;
        }
        const { fileKey: _, ...args } = finalizeArgsOf(pending);
        const cardId = yield* createUploadedCard(ctx, args);
        yield* markUploadCardMade(ctx, pending, cardId);
        yield* queueCardFile(ctx, { cardId, sourceKey });
        return cardId;
      })
    )
);

/** An SVG's sizes are drawn in a container, so they wait to be asked for. */
const isPicture = (type?: string) =>
  type?.startsWith("image/") === true && type !== "image/svg+xml";

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

const fileUnreadable = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, sourceKey }: StoreCardFileParams
) {
  const card = yield* cardOf(ctx, cardId);
  if (card && awaitsFile(card)) {
    yield* markUnfinishedCardStagesFailed(
      ctx,
      { cardId, stages: CARD_RUN_STAGES },
      FILE_UNREADABLE
    );
  }
  yield* consumeUploadSession(ctx, sourceKey);
});

/** Checks and stores a card's file, then has the card processed. */
export const storeCardFile = Effect.fn("uploads.storeCardFile")(function* (
  bg: BackgroundContext,
  params: StoreCardFileParams
) {
  const { cardId, sourceKey } = params;
  const pending = yield* pendingCardNow(bg, sourceKey);
  const waiting = yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      const card = yield* cardOf(ctx, cardId);
      if (card && awaitsFile(card)) {
        return true;
      }
      yield* consumeUploadSession(ctx, sourceKey);
      return false;
    })
  );
  if (!(pending && waiting)) {
    return;
  }
  const stored = yield* storeUploadedFile(bg, finalizeArgsOf(pending)).pipe(
    Effect.catchCause((cause) =>
      // A refusal is about the file itself; anything else is tried again.
      errorCode(thrownBy(cause)) === null
        ? Effect.failCause(cause)
        : Effect.as(
            bg.writing((ctx) => fileUnreadable(ctx, params)),
            null
          )
    )
  );
  if (!stored) {
    return;
  }
  const used = yield* bg
    .writing(
      Effect.fnUntraced(function* (ctx) {
        const card = yield* cardOf(ctx, cardId);
        const uses = card !== null && awaitsFile(card);
        if (uses) {
          const { cardType, fileMetadata } = yield* uploadedFileFields(stored);
          yield* patchCard(ctx, cardId, {
            fileKey: stored.fileKey,
            fileMetadata: fileMetadata as CardDoc["fileMetadata"],
            // A title the user has given it meanwhile stays.
            ...(card.metadataTitle === pending.fileName
              ? { metadataTitle: stored.fileName }
              : {}),
            type: cardType,
            updatedAt: ctx.now,
          });
          yield* queueCardProcessing(ctx, cardId, { reset: true });
        }
        yield* consumeUploadSession(ctx, sourceKey);
        return uses;
      })
    )
    .pipe(Effect.tapCause(() => deleteStoredObject(bg, stored.fileKey)));
  if (!used) {
    yield* deleteStoredObject(bg, stored.fileKey);
  } else if (isPicture(stored.storedFileType)) {
    yield* Effect.forkDetach(warmPicture(bg.env, stored.fileKey));
  }
});

const paramsOf = (row: DispatchRow) =>
  row.params as unknown as StoreCardFileParams;

registerDispatchKind("storeCardFile", {
  delivery: "call",
  onFailure: (ctx, row) => fileUnreadable(ctx, paramsOf(row)),
  run: (bg, row) => storeCardFile(bg, paramsOf(row)),
});
