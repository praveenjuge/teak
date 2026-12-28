import { decodeRequest } from "@teak/api/issues";
import { CreateCardRequest } from "@teak/api/schemas/cards";
import type { CardCreationSource } from "@teak/shared/telemetry/analytics";
import { isMarkdownFileName } from "@teak/shared/text/markdown";
import { Effect } from "effect";
import type { BackgroundContext } from "../background/context";
import {
  type CreateFileCardPayload,
  createCardPayload,
  explainInvalidTags,
} from "../cards/v1/payloads";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { V1Error } from "../reads/v1/envelope";
import { pendingFileCards } from "../vault/schema";
import { vaultRun } from "../vault/vaultSql";
import { refuse, type WriteContext } from "../writes/context";
import { VaultDocs } from "../writes/store";
import { validateUploadRequest } from "./fileChecks";

// The card a file on its way up becomes. An upload that sends `card` leaves a
// row here, so the backend makes the card once the file lands
// (`finishUpload.ts`) however the app ends. The row then keeps the card it
// became, written in the transaction that made it, so the app, the upload's
// own answer and R2's event can all ask for the card and only one is made.

export type PendingCardDoc = Doc<"pendingFileCards">;

export interface UploadedFile {
  fileName: string;
  fileSize: number;
  mimeType: string;
}

/** What an upload's `card` asked for, checked against its file. */
export interface UploadCardPlan {
  card: PendingCardDoc["card"];
  saveId?: string;
  source: CardCreationSource;
}

const PENDING_CARD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * An upload no older than this is sent to the same key again. Later, the
 * file may be deleted at any time as abandoned (after a day), and a deleted
 * key takes no new file.
 */
const REUSE_KEY_MS = 12 * 60 * 60 * 1000;

const invalid = (message: string, code = "INVALID_INPUT") =>
  new V1Error(400, code, message);

/** An upload's `card`, read by the same rules as a file's POST /v1/cards. */
export const uploadCardPlan = Effect.fnUntraced(function* (
  file: UploadedFile,
  card: Readonly<Record<string, unknown>>,
  source: CardCreationSource
): Effect.fn.Return<UploadCardPlan, ReadError | V1Error> {
  const { saveId, ...fields } = card;
  const decoded = decodeRequest(CreateCardRequest, {
    ...fields,
    ...file,
    fileKey: "upload",
    mimeType: file.mimeType || "application/octet-stream",
  });
  if ("error" in decoded) {
    return yield* Effect.fail(invalid(decoded.error));
  }
  const parsed = createCardPayload(decoded.value);
  if ("error" in parsed) {
    return yield* Effect.fail(
      invalid(parsed.error, parsed.code ?? "INVALID_INPUT")
    );
  }
  const { cardType, content, fileFacts, notes, tags } =
    parsed.payload as CreateFileCardPayload;
  const tagError = explainInvalidTags(tags);
  if (tagError) {
    return yield* Effect.fail(invalid(tagError));
  }
  const { format } = yield* validateUploadRequest(file);
  if (
    cardType &&
    !isMarkdownFileName(file.fileName) &&
    cardType !== format.cardType
  ) {
    return yield* Effect.fail(
      refuse(
        "TYPE_MISMATCH",
        `Uploaded file does not match expected ${cardType} type`
      )
    );
  }
  return {
    card: {
      ...(cardType ? { cardType } : {}),
      ...(content === undefined ? {} : { content }),
      ...(fileFacts ? { fileFacts: { ...fileFacts } } : {}),
      ...(notes ? { notes } : {}),
      ...(tags ? { tags } : {}),
    },
    ...(typeof saveId === "string" ? { saveId } : {}),
    source,
  };
});

export const readPendingCard = Effect.fnUntraced(function* (
  ctx: Pick<WriteContext, "docs">,
  sourceKey: string
) {
  const [row] = yield* ctx.docs.all<PendingCardDoc>(
    pendingFileCards,
    ctx.docs.sql`WHERE source_key = ${sourceKey} LIMIT 1`
  );
  return row ?? null;
});

/** `readPendingCard` outside a write: a look in the vault alone, no D1. */
export const pendingCardNow = (bg: BackgroundContext, sourceKey: string) =>
  readPendingCard({ docs: new VaultDocs(bg.stores.vault, bg.now) }, sourceKey);

/**
 * The upload an earlier try of the same save (`saveId`) made: one whose card
 * exists, or one recent enough to send the file to again.
 */
export const findSavedUpload = Effect.fnUntraced(function* (
  ctx: WriteContext,
  saveId: string | undefined,
  file: { fileName: string; fileSize: number }
): Effect.fn.Return<PendingCardDoc | null, ReadError> {
  if (saveId === undefined) {
    return null;
  }
  const [row] = yield* ctx.docs.all<PendingCardDoc>(
    pendingFileCards,
    ctx.docs
      .sql`WHERE save_id = ${saveId} AND expires_at > ${ctx.now} ORDER BY created_at DESC, creation_time DESC LIMIT 1`
  );
  if (!row) {
    return null;
  }
  if (row.fileName !== file.fileName || row.fileSize !== file.fileSize) {
    return yield* Effect.fail(
      refuse("CONFLICT", "This `card.saveId` was used for another file")
    );
  }
  return row.cardId || row.createdAt > ctx.now - REUSE_KEY_MS ? row : null;
});

/** Keeps what the file at `sourceKey` becomes, replacing an earlier say. */
export const rememberUploadCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  sourceKey: string,
  file: UploadedFile,
  { card, saveId, source }: UploadCardPlan
) {
  const row = {
    card,
    createdAt: ctx.now,
    expiresAt: ctx.now + PENDING_CARD_TTL_MS,
    fileName: file.fileName,
    fileSize: file.fileSize,
    fileType: file.mimeType,
    saveId,
    source,
    sourceKey,
  };
  const known = yield* readPendingCard(ctx, sourceKey);
  if (!known) {
    yield* ctx.docs.insert(pendingFileCards, row);
  } else if (!known.cardId) {
    yield* ctx.docs.patch(pendingFileCards, known.id, row);
  }
});

export const markUploadCardMade = Effect.fnUntraced(function* (
  ctx: WriteContext,
  pending: PendingCardDoc,
  cardId: string
) {
  yield* ctx.docs.patch(pendingFileCards, pending.id, { cardId });
});

export const deleteExpiredPendingCards = Effect.fn(
  "uploads.expirePendingCards"
)(function* (bg: BackgroundContext) {
  yield* bg.writing((ctx) =>
    vaultRun(
      ctx.vault
        .sql`DELETE FROM pending_file_cards WHERE expires_at < ${ctx.now}`
    )
  );
});
