import type { CardCreationSource } from "@teak/shared/analytics";
import type { CardType } from "@teak/shared/constants";
import {
  FileFormatValidationError,
  fileUploadErrorCode,
  inferFileFormat,
  isGenericMimeType,
  MAX_FILE_SIZE,
  validateFileFormat,
  validateFileName,
} from "@teak/shared/fileFormats";
import {
  buildCardObjectKey,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  isMarkdownFileName,
  MARKDOWN_CONTENT_MAX_BYTES,
} from "@teak/shared/markdown";
import {
  buildInitialProcessingStatus,
  stageCompleted,
} from "@teak/shared/processingStatus";
import { Effect, Result } from "effect";
import {
  checkEmailAttachmentClaim,
  completeEmailAttachment,
  type EmailAttachmentClaim,
} from "../../email/claims";
import type { FilesFinalizeImageResult } from "../../protocol";
import { registerOwnedObject } from "../../workflows/cardProcessing/vault/ownership";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { coreOp, isCoreConfigured } from "../background/core";
import { insertCard, type NewCard } from "../cards/cardWrites";
import { authorizeCardSave } from "../cards/createCard";
import { assertCardCapacity } from "../cards/usage";
import { vaultRun } from "../vault/vaultSql";
import { errorCode, refuse, type WriteContext } from "../writes/context";
import {
  queueCardOutcome,
  queueCardProcessing,
  queueObjectDeletion,
} from "../writes/outbox";

// An uploaded file becomes a card: `finalizeForUser`
// (`card/uploadCardAction.ts`), `finalizeUploadedCardForUser`
// (`publicApi/uploads.ts`) and `createUploadedCardForUser`
// (`card/uploadCard.ts`). The Core Worker moves the upload to the card's own
// key and says what it really is; the card is made in one vault write, which
// for an email's attachment also checks and completes its claim
// (src/inbound/claims.ts). A stored object no card took is deleted.

export interface FinalizeArgs {
  additionalMetadata?: unknown;
  cardType?: CardType;
  content?: string;
  /** A fixed id for the stored key, so a retried finalize writes one object. */
  destinationObjectId?: string;
  emailAttachment?: EmailAttachmentClaim;
  fileEtag?: string;
  fileKey: string;
  fileName: string;
  fileSize?: number;
  fileType?: string;
  notes?: string | null;
  source?: CardCreationSource;
  tags?: string[];
}

const fileError = (error: FileFormatValidationError) =>
  refuse(fileUploadErrorCode(error), error.message);

const normalizeMimeType = (value?: string): string | undefined => {
  const normalized = value?.split(";", 1)[0]?.trim().toLowerCase();
  return normalized || undefined;
};

const dropClientImageDimensions = (
  metadata: Record<string, unknown>
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(metadata).filter(
      ([key]) => key !== "height" && key !== "width"
    )
  );

const userPrefix = (env: BackgroundContext["env"], userId: string) =>
  `${filesCardKeyPrefix(parseFilesKeyPrefix(env.R2_KEY_PREFIX), userId)}/`;

/** `validateFinalizeUpload`: the name, key, ETag, size and type a client claims. */
export const validateFinalizeUpload = (
  ownKeyPrefix: string,
  args: FinalizeArgs
) => {
  const fileNameResult = Result.try(() => validateFileName(args.fileName));
  if (Result.isFailure(fileNameResult)) {
    const error = fileNameResult.failure;

    throw error instanceof FileFormatValidationError ? fileError(error) : error;
  }
  const fileName: string = fileNameResult.success;
  if (!args.fileKey.startsWith(ownKeyPrefix)) {
    throw refuse(
      "INVALID_STORAGE_KEY",
      "Uploaded file key does not belong to the current user"
    );
  }
  const fileEtag = args.fileEtag?.startsWith("W/")
    ? args.fileEtag.slice(2)
    : args.fileEtag;
  if (
    fileEtag !== undefined &&
    !/^"?[A-Za-z0-9+/=_-]{1,128}"?$/u.test(fileEtag)
  ) {
    throw refuse("INVALID_INPUT", "Uploaded file ETag is invalid");
  }
  const markdown = isMarkdownFileName(fileName);
  const maxBytes = markdown ? MARKDOWN_CONTENT_MAX_BYTES : MAX_FILE_SIZE;
  if (
    args.fileSize === undefined ||
    !Number.isSafeInteger(args.fileSize) ||
    args.fileSize < 0 ||
    args.fileSize > maxBytes
  ) {
    throw refuse(
      markdown ? "CONTENT_TOO_LARGE" : "FILE_TOO_LARGE",
      `Uploaded file must not exceed ${maxBytes} bytes`
    );
  }
  const requestedMimeType = normalizeMimeType(args.fileType);
  const attempt = Result.try(() =>
    validateFileFormat({ fileName, mimeType: requestedMimeType })
  );
  if (Result.isFailure(attempt)) {
    const error = attempt.failure;

    throw error instanceof FileFormatValidationError ? fileError(error) : error;
  }
  return { fileEtag, fileName, markdown, requestedMimeType };
};

const UPLOAD_FILE_FACT_FIELDS = [
  "recordingTimestamp",
  "duration",
  "width",
  "height",
] as const;

const readUploadFileFacts = (
  metadata: unknown
): Partial<Record<(typeof UPLOAD_FILE_FACT_FIELDS)[number], number>> => {
  const facts: Partial<
    Record<(typeof UPLOAD_FILE_FACT_FIELDS)[number], number>
  > = {};
  if (typeof metadata !== "object" || metadata === null) {
    return facts;
  }
  for (const field of UPLOAD_FILE_FACT_FIELDS) {
    const value: unknown = Reflect.get(metadata, field);
    if (!value) {
      continue;
    }
    if (typeof value !== "number") {
      throw refuse(
        "INVALID_INPUT",
        `additionalMetadata.${field} must be a number`
      );
    }
    facts[field] = value;
  }
  return facts;
};

export interface UploadedCardArgs {
  additionalMetadata?: unknown;
  cardType?: CardType;
  content?: string;
  fileKey: string;
  fileName: string;
  fileSize?: number;
  fileType?: string;
  metadataSource?: string;
  notes?: string | null;
  source?: CardCreationSource;
  storedFileSize?: number;
  storedFileType?: string;
  tags?: string[];
}

/** `createUploadedCardForUser`: the card for a stored file, queued to process. */
export const createUploadedCard = (
  ctx: WriteContext,
  args: UploadedCardArgs
): string => {
  const { hasPremium } = authorizeCardSave(ctx);
  assertCardCapacity(ctx, hasPremium);
  if (!args.fileKey.startsWith(userPrefix(ctx.env, ctx.teakUserId))) {
    throw refuse(
      "INVALID_STORAGE_KEY",
      "Uploaded file key does not belong to the current user"
    );
  }
  const fileType = args.fileType?.trim().toLowerCase();
  const storedFileType = args.storedFileType?.trim().toLowerCase();
  if (
    args.storedFileSize !== undefined &&
    args.fileSize !== undefined &&
    args.fileSize !== args.storedFileSize
  ) {
    throw refuse(
      "INVALID_INPUT",
      "Uploaded file size does not match the stored object"
    );
  }
  if ((args.storedFileSize ?? args.fileSize ?? 0) > MAX_FILE_SIZE) {
    throw refuse(
      "FILE_TOO_LARGE",
      `Uploaded file must not exceed ${MAX_FILE_SIZE} bytes`
    );
  }
  const { declaredFormat, storedFormat } = Result.try(() => {
    const declaredFormat = validateFileFormat({
      fileName: args.fileName,
      mimeType: fileType,
    });
    const storedFormat = validateFileFormat({
      fileName: args.fileName,
      mimeType: storedFileType,
    });
    return { declaredFormat, storedFormat };
  }).pipe(
    Result.getOrElse((error) => {
      throw error instanceof FileFormatValidationError
        ? fileError(error)
        : error;
    })
  );
  if (declaredFormat.id !== storedFormat.id) {
    throw refuse(
      "INVALID_INPUT",
      "Uploaded file type does not match the stored object"
    );
  }
  const cardType = storedFormat.cardType;
  if (args.cardType && args.cardType !== cardType) {
    throw refuse(
      "TYPE_MISMATCH",
      `Uploaded file does not match expected ${args.cardType} type`
    );
  }
  let resolvedMimeType = storedFormat.mimeType;
  if (fileType && !isGenericMimeType(fileType)) {
    resolvedMimeType = fileType;
  }
  if (storedFileType && !isGenericMimeType(storedFileType)) {
    resolvedMimeType = storedFileType;
  }
  const fileMetadata = Object.fromEntries(
    Object.entries({
      extension: storedFormat.extension,
      fileName: args.fileName,
      fileSize: args.storedFileSize ?? args.fileSize,
      kind: storedFormat.kind,
      language: storedFormat.language,
      mimeType: resolvedMimeType,
      ...(storedFormat.id === "gif" && { preview: { animated: true } }),
      ...readUploadFileFacts(args.additionalMetadata),
    }).filter(([, value]) => value !== undefined)
  );
  const card = {
    content: args.content || "",
    type: cardType,
    fileKey: args.fileKey,
    fileMetadata,
    metadataTitle: args.fileName,
    ...(args.notes === null || args.notes === undefined
      ? {}
      : { notes: args.notes }),
    ...(args.tags ? { tags: args.tags } : {}),
    ...(args.metadataSource
      ? { metadata: { source: args.metadataSource } }
      : {}),
    processingStatus: buildInitialProcessingStatus({
      now: ctx.now,
      cardType,
      classificationStatus: stageCompleted(ctx.now, 1),
    }),
    createdAt: ctx.now,
    updatedAt: ctx.now,
  } as unknown as NewCard;
  const cardId = insertCard(ctx, card, { hasPremium });
  queueCardProcessing(ctx, cardId, { reset: true });
  queueCardOutcome(ctx, {
    cardId,
    cardType,
    outcome: "success",
    source: args.source ?? "unknown",
    userId: ctx.teakUserId,
  });
  return cardId;
};

/**
 * `finalizeUploadedCardForUser`: an email's attachment finalized before (a
 * retry) keeps its card, and one another finalize now holds is refused.
 */
export const finalizeUploadedCard = (
  ctx: WriteContext,
  args: UploadedCardArgs & { emailAttachment?: EmailAttachmentClaim }
): { cardId: string; status: "created" } => {
  const { emailAttachment, ...card } = args;
  const claimed = emailAttachment
    ? checkEmailAttachmentClaim(ctx, emailAttachment)
    : null;
  if (claimed) {
    return { cardId: claimed, status: "created" };
  }
  const fileNameResult = Result.try(() => validateFileName(card.fileName));
  if (Result.isFailure(fileNameResult)) {
    const error = fileNameResult.failure;

    throw error instanceof FileFormatValidationError ? fileError(error) : error;
  }
  const fileName: string = fileNameResult.success;
  const cardId = createUploadedCard(ctx, {
    ...card,
    fileName,
    ...(emailAttachment ? { metadataSource: "email" } : {}),
  });
  if (emailAttachment) {
    completeEmailAttachment(ctx, emailAttachment, cardId);
  }
  return { cardId, status: "created" };
};

/** `consumeSessionBySourceKey`: the upload's session ends; its source goes. */
const consumeUploadSession = (ctx: WriteContext, sourceKey: string) => {
  vaultRun(
    ctx.vault
      .sql`DELETE FROM file_upload_sessions WHERE source_key = ${sourceKey}`
  );
  queueObjectDeletion(ctx, sourceKey);
};

/** Deletes an object no card took; a failure is left for the sweeps. */
const deleteObject = (bg: BackgroundContext, key: string) =>
  coreOp(bg.env, (core) => core.deleteObject({ key })).pipe(Effect.ignore);

/** A synchronous check, failing with the refusal (or error) it threw. */
const checked = <A>(check: () => A) =>
  Effect.try({ try: check, catch: (error): unknown => error });

/** The file format a check reads, its refusal in the app's codes. */
const formatChecked = <A>(check: () => A) =>
  checked(check).pipe(
    Effect.mapError((error) =>
      error instanceof FileFormatValidationError ? fileError(error) : error
    )
  );

/**
 * `finalizeForUser`: moves the vault owner's upload to its card's key, checks
 * it is what it claimed, and makes the card. Refusals carry the app's codes.
 */
export const finalizeUpload = Effect.fn("uploads.finalize")(function* (
  bg: BackgroundContext,
  args: FinalizeArgs
) {
  if (!isCoreConfigured(bg.env)) {
    return yield* Effect.fail(new Error("files_worker_not_configured"));
  }
  const userId = bg.teakUserId;
  const validated = yield* checked(() =>
    validateFinalizeUpload(userPrefix(bg.env, userId), args)
  );
  const isImageUpload =
    inferFileFormat({ fileName: validated.fileName })?.cardType === "image";
  const destinationKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
    userId,
    cardId: "stored",
    role: "file",
    fileName: validated.fileName,
    objectId: args.destinationObjectId,
  });
  const owned = yield* registerOwnedObject(bg, { key: destinationKey, userId });
  if (!owned) {
    return yield* Effect.fail(new Error("account_storage_write_denied"));
  }
  const params = {
    destinationKey,
    expectedEtag: validated.fileEtag,
    expectedSize: args.fileSize,
    readText: validated.markdown ? true : undefined,
    sourceKey: args.fileKey,
  };
  const outcome = isImageUpload
    ? yield* coreOp(bg.env, (core) => core.finalizeImageUpload(params))
    : yield* coreOp(bg.env, (core) => core.finalizeUpload(params));
  if (outcome.kind !== "ok") {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        isImageUpload
          ? "Uploaded file is not a decodable image"
          : "Uploaded file was not found"
      )
    );
  }
  const trustedImageFacts =
    isImageUpload && "decodedFormat" in outcome.data
      ? (outcome.data as FilesFinalizeImageResult)
      : null;
  const storedMimeType = normalizeMimeType(outcome.data.storedMimeType);
  const verifiedMimeType = normalizeMimeType(
    trustedImageFacts?.decodedFormat ?? storedMimeType
  );
  yield* formatChecked(() => {
    const requested = validateFileFormat({
      fileName: validated.fileName,
      mimeType: validated.requestedMimeType,
    });
    const stored = validateFileFormat({
      fileName: validated.fileName,
      mimeType: verifiedMimeType,
    });
    if (requested.id !== stored.id) {
      throw refuse(
        "INVALID_INPUT",
        "Uploaded file type does not match the stored object"
      );
    }
  }).pipe(Effect.tapError(() => deleteObject(bg, destinationKey)));
  const additionalMetadata =
    typeof args.additionalMetadata === "object" &&
    args.additionalMetadata !== null &&
    !Array.isArray(args.additionalMetadata)
      ? { ...(args.additionalMetadata as Record<string, unknown>) }
      : {};
  const result = yield* bg
    .writing((ctx) =>
      finalizeUploadedCard(ctx, {
        additionalMetadata: {
          ...(isImageUpload
            ? dropClientImageDimensions(additionalMetadata)
            : additionalMetadata),
          ...(trustedImageFacts?.width && trustedImageFacts?.height
            ? {
                height: trustedImageFacts.height,
                width: trustedImageFacts.width,
              }
            : {}),
        },
        cardType: validated.markdown ? "text" : args.cardType,
        content: validated.markdown ? outcome.data.content : args.content,
        ...(args.emailAttachment
          ? { emailAttachment: args.emailAttachment }
          : {}),
        fileKey: destinationKey,
        fileName: validated.fileName,
        fileSize: args.fileSize,
        fileType: verifiedMimeType ?? args.fileType,
        notes: args.notes ?? undefined,
        source: args.source,
        storedFileSize: outcome.data.storedFileSize,
        storedFileType: storedMimeType,
        tags: args.tags,
      })
    )
    .pipe(
      Effect.tapCause((cause) =>
        // Another finalize holds this attachment and may already point a
        // card at the same fixed key; the object is theirs.
        errorCode(thrownBy(cause)) === "IN_PROGRESS"
          ? Effect.void
          : deleteObject(bg, destinationKey)
      )
    );
  yield* bg
    .writing((ctx) => consumeUploadSession(ctx, args.fileKey))
    .pipe(Effect.ignoreCause);
  return { success: true as const, cardId: result.cardId };
});
