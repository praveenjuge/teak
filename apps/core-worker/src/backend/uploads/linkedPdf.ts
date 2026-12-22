import type { Doc } from "@teak/api/appApi/model";
import type { Value } from "@teak/api/appApi/wireValue";
import type { PublicApiOperationId } from "@teak/api/contract";
import {
  buildCardObjectKey,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import { isArxivPdfUrl, parseArxivId } from "@teak/shared/utils/arxiv";
import { Effect, Schema } from "effect";
import type { FilesLinkedPdfResult } from "../../protocol";
import { uuidUnsafe } from "../../services/crypto";
import { type AccountWrites, accountWrite } from "../account/context";
import { isTeakApp } from "../auth/v1Caller";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { coreOp, isCoreConfigured } from "../background/core";
import { loadCard, type V1Write } from "../cards/v1/writes";
import { DocumentId, isDocumentId, ReadError } from "../reads/appApi";
import { V1Error } from "../reads/v1/envelope";
import { cards, linkedPdfs } from "../vault/schema";
import {
  appError,
  errorCode,
  refuse,
  type WriteContext,
} from "../writes/context";
import { queueBackendEvent, queueObjectDeletion } from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";
import { createUploadedCard } from "./finalize";
import { ensureCardQuotaAvailable, pendingUploadRegistered } from "./mint";
import { ownerBackground, v1Background } from "./owner";

// Save PDF: an arXiv link's paper, downloaded by the Core Worker and saved
// as its own document card (`card/saveLinkedPdf.ts`, `card/linkedPdfs.ts`),
// as the apps do (`card/saveLinkedPdf:saveLinkedPdf`) and as `/v1` does
// (`POST /v1/cards/{cardId}/save-pdf`). A `linkedPdfs` row claims the save,
// so two at once make one card and a saved paper answers its card.

type CardDoc = Doc<"cards">;
type LinkedPdfDoc = Doc<"linkedPdfs">;

/** `LINKED_PDF_CLAIM_TTL_MS`: the download's timeout and a margin. */
const STORE_LINKED_PDF_TIMEOUT_MS = 150_000;
const LINKED_PDF_CLAIM_TTL_MS = STORE_LINKED_PDF_TIMEOUT_MS + 30_000;

export const SAVE_PDF_ERROR_MESSAGES = {
  IN_PROGRESS: "This PDF is already being saved. Try again in a moment.",
  NO_PDF: "This card has no PDF to save.",
  NOT_FOUND: "Card not found",
  RATE_LIMITED: "You're saving quickly. Try again in a minute.",
  TRASHED: "Restore this card from Trash before saving its PDF.",
} as const;

export const SAVE_PDF_DOWNLOAD_MESSAGES = {
  SERVICE_UNAVAILABLE: "Couldn't get the PDF from arXiv. Try again.",
  FILE_TOO_LARGE: "This PDF is too large. Teak keeps files up to 100 MB.",
  UNSUPPORTED_TYPE: "arXiv didn't send a PDF for this paper.",
} as const;

const downloadFailed = (code: keyof typeof SAVE_PDF_DOWNLOAD_MESSAGES) =>
  refuse(code, SAVE_PDF_DOWNLOAD_MESSAGES[code]);

const linkedPdfFileName = (pdfUrl: string) =>
  `${(parseArxivId(pdfUrl) ?? "paper").replace(/\//g, "-")}.pdf`;

type LinkedPdfClaim =
  | { cardId: string; kind: "existing" }
  | {
      claimToken: string;
      fileKey: string;
      kind: "claimed";
      linkedPdfId: string;
      pdfUrl: string;
    };

const existingDocument = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: LinkedPdfDoc
): Effect.fn.Return<string | null> {
  if (row.status !== "done" || !row.cardId) {
    return null;
  }
  const card = yield* ctx.docs.get<CardDoc>(cards, row.cardId);
  return card && !card.isDeleted ? card._id : null;
});

const rowForCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const rows = yield* ctx.docs.all<LinkedPdfDoc>(
    linkedPdfs,
    ctx.docs.sql`WHERE source_card_id = ${cardId} LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

const claimLinkedPdf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<LinkedPdfClaim, ReadError> {
  const card = isDocumentId(cardId)
    ? yield* ctx.docs.get<CardDoc>(cards, cardId)
    : null;
  if (!card) {
    return yield* Effect.fail(
      refuse("NOT_FOUND", SAVE_PDF_ERROR_MESSAGES.NOT_FOUND)
    );
  }
  if (card.isDeleted) {
    return yield* Effect.fail(
      refuse("CONFLICT", SAVE_PDF_ERROR_MESSAGES.TRASHED)
    );
  }
  const pdfUrl = (
    card.metadata as { linkCategory?: { pdfUrl?: string } } | undefined
  )?.linkCategory?.pdfUrl;
  const arxivId = pdfUrl ? parseArxivId(pdfUrl) : null;
  if (card.type !== "link" || !(pdfUrl && arxivId && isArxivPdfUrl(pdfUrl))) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", SAVE_PDF_ERROR_MESSAGES.NO_PDF)
    );
  }
  const row = yield* rowForCard(ctx, card._id);
  if (row && row.pdfUrl === pdfUrl) {
    const existingId = yield* existingDocument(ctx, row);
    if (existingId) {
      return { cardId: existingId, kind: "existing" };
    }
    if (
      row.status === "pending" &&
      ctx.now - row.updatedAt < LINKED_PDF_CLAIM_TTL_MS
    ) {
      return yield* Effect.fail(
        refuse("IN_PROGRESS", SAVE_PDF_ERROR_MESSAGES.IN_PROGRESS)
      );
    }
  }
  yield* ensureCardQuotaAvailable(ctx);
  const allowed = yield* spendLimit(ctx, "savePdf", { key: ctx.teakUserId });
  if (!allowed.ok) {
    return yield* Effect.fail(
      appError({
        code: "RATE_LIMITED",
        message: SAVE_PDF_ERROR_MESSAGES.RATE_LIMITED,
        limit: RATE_LIMIT_CONFIG.savePdf.capacity,
        retryAt: ctx.now + allowed.retryAfter,
      } as Value)
    );
  }
  const claimToken = uuidUnsafe();
  const fileKey =
    row && row.pdfUrl === pdfUrl && row.status !== "done"
      ? row.fileKey
      : buildCardObjectKey({
          envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
          userId: ctx.teakUserId,
          cardId: "stored",
          role: "file",
          fileName: linkedPdfFileName(pdfUrl),
        });
  if (row && row.status !== "done" && row.fileKey !== fileKey) {
    yield* queueObjectDeletion(ctx, row.fileKey);
  }
  let linkedPdfId: string;
  if (row) {
    yield* ctx.docs.patch(linkedPdfs, row._id, {
      cardId: undefined,
      claimToken,
      fileKey,
      pdfUrl,
      status: "pending",
      updatedAt: ctx.now,
    });
    linkedPdfId = row._id;
  } else {
    linkedPdfId = yield* ctx.docs.insert(linkedPdfs, {
      claimToken,
      createdAt: ctx.now,
      fileKey,
      pdfUrl,
      sourceCardId: card._id,
      status: "pending",
      updatedAt: ctx.now,
    });
  }
  return { claimToken, fileKey, kind: "claimed", linkedPdfId, pdfUrl };
});

const completeLinkedPdf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    claimToken: string;
    fileSize: number;
    linkedPdfId: string;
    source: "api" | "web";
    storedMimeType: string;
  }
) {
  const row = yield* ctx.docs.get<LinkedPdfDoc>(linkedPdfs, args.linkedPdfId);
  if (!row) {
    return yield* Effect.fail(
      refuse("NOT_FOUND", SAVE_PDF_ERROR_MESSAGES.NOT_FOUND)
    );
  }
  const existingId = yield* existingDocument(ctx, row);
  if (existingId) {
    return { cardId: existingId, created: false };
  }
  if (row.claimToken !== args.claimToken || row.status !== "pending") {
    return yield* Effect.fail(
      refuse("IN_PROGRESS", SAVE_PDF_ERROR_MESSAGES.IN_PROGRESS)
    );
  }
  const cardId = yield* createUploadedCard(ctx, {
    cardType: "document",
    fileKey: row.fileKey,
    fileName: linkedPdfFileName(row.pdfUrl),
    fileSize: args.fileSize,
    fileType: "application/pdf",
    source: args.source,
    storedFileSize: args.fileSize,
    storedFileType: args.storedMimeType,
  });
  yield* ctx.docs.patch(linkedPdfs, row._id, {
    cardId,
    status: "done",
    updatedAt: ctx.now,
  });
  return { cardId, created: true };
});

const failLinkedPdf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: { claimToken: string; fileKey: string; linkedPdfId: string }
) {
  const row = yield* ctx.docs.get<LinkedPdfDoc>(linkedPdfs, args.linkedPdfId);
  if (!row || row.fileKey !== args.fileKey) {
    yield* queueObjectDeletion(ctx, args.fileKey);
    return;
  }
  if (row.status === "pending" && row.claimToken === args.claimToken) {
    yield* ctx.docs.patch(linkedPdfs, row._id, {
      status: "failed",
      updatedAt: ctx.now,
    });
  }
});

const downloadFailure = (
  result: Extract<FilesLinkedPdfResult, { stored: false }>
) => {
  if (result.reason === "too_large") {
    return downloadFailed("FILE_TOO_LARGE");
  }
  if (result.reason === "unsupported_type") {
    return downloadFailed("UNSUPPORTED_TYPE");
  }
  return downloadFailed("SERVICE_UNAVAILABLE");
};

export const saveLinkedPdf = Effect.fn("uploads.saveLinkedPdf")(function* (
  bg: BackgroundContext,
  cardId: string,
  source: "api" | "web"
) {
  if (!isCoreConfigured(bg.env)) {
    return yield* Effect.fail(downloadFailed("SERVICE_UNAVAILABLE"));
  }
  const claim = yield* bg.writing((ctx) => claimLinkedPdf(ctx, cardId));
  if (claim.kind === "existing") {
    return { cardId: claim.cardId, created: false };
  }
  return yield* Effect.gen(function* () {
    yield* pendingUploadRegistered(bg, claim.fileKey);
    const outcome = yield* coreOp(
      bg.env,
      (core) =>
        core.storeLinkedPdf({
          destinationKey: claim.fileKey,
          url: claim.pdfUrl,
        }),
      { timeoutMs: STORE_LINKED_PDF_TIMEOUT_MS }
    ).pipe(Effect.mapError(() => downloadFailed("SERVICE_UNAVAILABLE")));
    if (outcome.kind !== "ok") {
      return yield* Effect.fail(downloadFailed("SERVICE_UNAVAILABLE"));
    }
    if (!outcome.data.stored) {
      return yield* Effect.fail(downloadFailure(outcome.data));
    }
    const stored = outcome.data;
    return yield* bg.writing((ctx) =>
      completeLinkedPdf(ctx, {
        claimToken: claim.claimToken,
        fileSize: stored.size,
        linkedPdfId: claim.linkedPdfId,
        source,
        storedMimeType: stored.contentType,
      })
    );
  }).pipe(
    Effect.onError(() =>
      bg.writing((ctx) => failLinkedPdf(ctx, claim)).pipe(Effect.ignoreCause)
    )
  );
});

export const LINKED_PDF_WRITES: AccountWrites = {
  "card/saveLinkedPdf:saveLinkedPdf": accountWrite(
    Schema.Struct({ cardId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { cardId }) {
      return yield* saveLinkedPdf(yield* ownerBackground(ctx), cardId, "web");
    })
  ),
};

/** `SAVE_PDF_ERROR_STATUS`: the save's refusals `/v1` answers past 400. */
const SAVE_PDF_ERROR_STATUS: Partial<Record<string, number>> = {
  FILE_TOO_LARGE: 413,
  IN_PROGRESS: 409,
  SERVICE_UNAVAILABLE: 503,
  UNSUPPORTED_TYPE: 415,
};

/**
 * POST /v1/cards/{cardId}/save-pdf (`handleSavePdfRequest`). A Teak app's
 * save makes a `web` card and sends its own analytics event.
 */
const saveCardPdf: V1Write = Effect.fn("v1.saveCardPdf")(function* (call) {
  const card = yield* loadCard(call, { includeDeleted: true });
  const bg = v1Background(call);
  const fromApp = isTeakApp(call.cardSource);
  const result = yield* saveLinkedPdf(
    bg,
    card._id,
    fromApp ? "web" : "api"
  ).pipe(
    Effect.catchCause((cause) => {
      const error = thrownBy(cause);
      const code = errorCode(error);
      const status = code ? SAVE_PDF_ERROR_STATUS[code] : undefined;
      if (code && status && error instanceof ReadError) {
        const { message } = error.data as { message?: unknown };
        return Effect.fail(new V1Error(status, code, String(message)));
      }
      return Effect.failCause(cause);
    })
  );
  if (result.created && !fromApp) {
    yield* bg.writing((ctx) =>
      queueBackendEvent(ctx, "link_pdf_saved", ctx.teakUserId, {
        source: "api",
      })
    );
  }
  return { status: result.created ? 201 : 200, body: result };
});

export const LINKED_PDF_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = { saveCardPdf };

export const LINKED_PDF_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = { saveCardPdf: "Failed to save the PDF" };
