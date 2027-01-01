import type { CardCreationSource } from "@teak/shared/telemetry/analytics";
import type { CardType } from "@teak/shared/constants";
import {
  extensionForMimeType,
  FILE_VALIDATION_MESSAGES,
  FileFormatValidationError,
  inferFileFormat,
  isGenericMimeType,
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_SIZE,
  mimeTypeForFormat,
  validateFileFormat,
  validateFileName,
} from "@teak/shared/files/fileFormats";
import {
  buildCardObjectKey,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  isMarkdownFileName,
  MARKDOWN_CONTENT_MAX_BYTES,
} from "@teak/shared/text/markdown";
import {
  buildInitialProcessingStatus,
  isFileUnreadable,
  stageCompleted,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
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
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import { vaultRun } from "../vault/vaultSql";
import {
  checked,
  errorCode,
  refuse,
  type WriteContext,
} from "../writes/context";
import {
  queueCardOutcome,
  queueCardProcessing,
  queueObjectDeletion,
} from "../writes/outbox";
import { fileRefusal } from "./fileChecks";
import {
  markUploadCardMade,
  pendingCardNow,
  readPendingCard,
} from "./pendingCards";

export interface FinalizeArgs {
  additionalMetadata?: unknown;
  cardType?: CardType;
  content?: string;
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

/**
 * The name a decoded picture is kept under. A web page's "photo.jpg" is often
 * WebP inside, and files are served by the type their name gives, so a wrong
 * ending gives way to the right one. A name that already fits stays.
 */
const nameForDecodedImage = (
  fileName: string,
  decodedMimeType: string | undefined
): string => {
  // BMP and TIFF share a format, which has no one ending of its own.
  const extension =
    extensionForMimeType(decodedMimeType) ?? decodedMimeType?.split("/")[1];
  if (
    !extension ||
    inferFileFormat({ fileName, mimeType: decodedMimeType }) ||
    !inferFileFormat({
      fileName: `picture.${extension}`,
      mimeType: decodedMimeType,
    })
  ) {
    return fileName;
  }
  // A file called just "jpg" is a picture too, with no dot to cut at.
  const dot = fileName.lastIndexOf(".");
  const stem = dot === -1 ? fileName : fileName.slice(0, dot);
  const room = MAX_FILE_NAME_LENGTH - extension.length - 1;
  // A cut through an emoji would leave half of it, which no link can hold.
  const kept = stem.slice(0, room).replace(/[\uD800-\uDBFF]$/u, "");
  return `${kept}.${extension}`;
};

const userPrefix = (env: BackgroundContext["env"], userId: string) =>
  `${filesCardKeyPrefix(parseFilesKeyPrefix(env.R2_KEY_PREFIX), userId)}/`;

/** `validateFinalizeUpload`: the name, key, ETag, size and type a client claims. */
export const validateFinalizeUpload = Effect.fnUntraced(function* (
  ownKeyPrefix: string,
  args: FinalizeArgs
) {
  const fileName = yield* checked(
    () => validateFileName(args.fileName),
    fileRefusal
  );
  if (!args.fileKey.startsWith(ownKeyPrefix)) {
    return yield* Effect.fail(
      refuse(
        "INVALID_STORAGE_KEY",
        "Uploaded file key does not belong to the current user"
      )
    );
  }
  const fileEtag = args.fileEtag?.startsWith("W/")
    ? args.fileEtag.slice(2)
    : args.fileEtag;
  if (
    fileEtag !== undefined &&
    !/^"?[A-Za-z0-9+/=_-]{1,128}"?$/u.test(fileEtag)
  ) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", "Uploaded file ETag is invalid")
    );
  }
  const markdown = isMarkdownFileName(fileName);
  const maxBytes = markdown ? MARKDOWN_CONTENT_MAX_BYTES : MAX_FILE_SIZE;
  if (
    args.fileSize === undefined ||
    !Number.isSafeInteger(args.fileSize) ||
    args.fileSize < 0 ||
    args.fileSize > maxBytes
  ) {
    return yield* Effect.fail(
      refuse(
        markdown ? "CONTENT_TOO_LARGE" : "FILE_TOO_LARGE",
        `Uploaded file must not exceed ${maxBytes} bytes`
      )
    );
  }
  const requestedMimeType = normalizeMimeType(args.fileType);
  yield* checked(
    () => validateFileFormat({ fileName, mimeType: requestedMimeType }),
    fileRefusal
  );
  return { fileEtag, fileName, markdown, requestedMimeType };
});

const UPLOAD_FILE_FACT_FIELDS = [
  "recordingTimestamp",
  "duration",
  "width",
  "height",
] as const;

const readUploadFileFacts = Effect.fnUntraced(function* (
  metadata: unknown
): Effect.fn.Return<
  Partial<Record<(typeof UPLOAD_FILE_FACT_FIELDS)[number], number>>,
  ReadError
> {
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
      return yield* Effect.fail(
        refuse("INVALID_INPUT", `additionalMetadata.${field} must be a number`)
      );
    }
    facts[field] = value;
  }
  return facts;
});

export interface UploadedCardArgs {
  additionalMetadata?: unknown;
  cardType?: CardType;
  content?: string;
  /** None while the backend still has the file to check and store. */
  fileKey?: string;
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

/** The type and file facts a card gets from its file, checked again. */
export const uploadedFileFields = Effect.fnUntraced(function* (
  args: UploadedCardArgs
): Effect.fn.Return<
  { cardType: CardType; fileMetadata: Record<string, unknown> },
  ReadError
> {
  const fileType = args.fileType?.trim().toLowerCase();
  const storedFileType = args.storedFileType?.trim().toLowerCase();
  if (
    args.storedFileSize !== undefined &&
    args.fileSize !== undefined &&
    args.fileSize !== args.storedFileSize
  ) {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        "Uploaded file size does not match the stored object"
      )
    );
  }
  if ((args.storedFileSize ?? args.fileSize ?? 0) > MAX_FILE_SIZE) {
    return yield* Effect.fail(
      refuse(
        "FILE_TOO_LARGE",
        `Uploaded file must not exceed ${MAX_FILE_SIZE} bytes`
      )
    );
  }
  const { declaredFormat, storedFormat } = yield* checked(() => {
    const declaredFormat = validateFileFormat({
      fileName: args.fileName,
      mimeType: fileType,
    });
    const storedFormat = validateFileFormat({
      fileName: args.fileName,
      mimeType: storedFileType,
    });
    return { declaredFormat, storedFormat };
  }, fileRefusal);
  if (declaredFormat.id !== storedFormat.id) {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        "Uploaded file type does not match the stored object"
      )
    );
  }
  const cardType = storedFormat.cardType;
  if (args.cardType && args.cardType !== cardType) {
    return yield* Effect.fail(
      refuse(
        "TYPE_MISMATCH",
        `Uploaded file does not match expected ${args.cardType} type`
      )
    );
  }
  const resolvedMimeType = mimeTypeForFormat(
    storedFormat,
    isGenericMimeType(storedFileType) ? fileType : storedFileType
  );
  const fileMetadata = Object.fromEntries(
    Object.entries({
      extension: storedFormat.extension,
      fileName: args.fileName,
      fileSize: args.storedFileSize ?? args.fileSize,
      kind: storedFormat.kind,
      language: storedFormat.language,
      mimeType: resolvedMimeType,
      ...(storedFormat.id === "gif" && { preview: { animated: true } }),
      ...(yield* readUploadFileFacts(args.additionalMetadata)),
    }).filter(([, value]) => value !== undefined)
  );
  return { cardType, fileMetadata };
});

export const createUploadedCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: UploadedCardArgs
): Effect.fn.Return<string, ReadError> {
  const { hasPremium } = yield* authorizeCardSave(ctx);
  yield* assertCardCapacity(ctx, hasPremium);
  if (
    args.fileKey !== undefined &&
    !args.fileKey.startsWith(userPrefix(ctx.env, ctx.teakUserId))
  ) {
    return yield* Effect.fail(
      refuse(
        "INVALID_STORAGE_KEY",
        "Uploaded file key does not belong to the current user"
      )
    );
  }
  const { cardType, fileMetadata } = yield* uploadedFileFields(args);
  const card = {
    content: args.content || "",
    type: cardType,
    ...(args.fileKey === undefined ? {} : { fileKey: args.fileKey }),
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
  const cardId = yield* insertCard(ctx, card, { hasPremium });
  if (args.fileKey !== undefined) {
    yield* queueCardProcessing(ctx, cardId, { reset: true });
  }
  yield* queueCardOutcome(ctx, {
    cardId,
    cardType,
    outcome: "success",
    source: args.source ?? "unknown",
    userId: ctx.teakUserId,
  });
  return cardId;
});

export const finalizeUploadedCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: UploadedCardArgs & { emailAttachment?: EmailAttachmentClaim }
): Effect.fn.Return<{ cardId: string; status: "created" }, ReadError> {
  const { emailAttachment, ...card } = args;
  const claimed = emailAttachment
    ? yield* checkEmailAttachmentClaim(ctx, emailAttachment)
    : null;
  if (claimed) {
    return { cardId: claimed, status: "created" };
  }
  const fileName = yield* checked(
    () => validateFileName(card.fileName),
    fileRefusal
  );
  const cardId = yield* createUploadedCard(ctx, {
    ...card,
    fileName,
    ...(emailAttachment ? { metadataSource: "email" } : {}),
  });
  if (emailAttachment) {
    yield* completeEmailAttachment(ctx, emailAttachment, cardId);
  }
  return { cardId, status: "created" };
});

/** A card made as its file landed, before the file is checked and stored. */
export const awaitsFile = (card: Doc<"cards">): boolean =>
  !(card.fileKey || isFileUnreadable(card.processingStatus));

export const consumeUploadSession = Effect.fnUntraced(function* (
  ctx: WriteContext,
  sourceKey: string
) {
  yield* vaultRun(
    ctx.vault
      .sql`DELETE FROM file_upload_sessions WHERE source_key = ${sourceKey}`
  );
  yield* queueObjectDeletion(ctx, sourceKey);
});

export const deleteStoredObject = (bg: BackgroundContext, key: string) =>
  coreOp(bg.env, (core) => core.deleteObject({ key })).pipe(Effect.ignore);

/**
 * Checks a landed file and copies it to a key only the backend writes to:
 * what a card needs to hold it. Refuses a file that can't be a card's; any
 * other failure may pass, so it is worth another try.
 */
export const storeUploadedFile = Effect.fn("uploads.storeFile")(function* (
  bg: BackgroundContext,
  args: FinalizeArgs
) {
  if (!isCoreConfigured(bg.env)) {
    return yield* Effect.fail(new Error("files_worker_not_configured"));
  }
  const userId = bg.teakUserId;
  const validated = yield* validateFinalizeUpload(
    userPrefix(bg.env, userId),
    args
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
  const fileName = trustedImageFacts
    ? nameForDecodedImage(validated.fileName, verifiedMimeType)
    : validated.fileName;
  const renamed = fileName !== validated.fileName;
  yield* checked(() => {
    const stored = validateFileFormat({
      fileName,
      mimeType: verifiedMimeType,
    });
    // Read from the bytes, so unlike a type a client sends, one this format
    // doesn't have can't be put down to a system's odd name for it.
    if (
      trustedImageFacts &&
      verifiedMimeType &&
      !stored.mimeTypes.includes(verifiedMimeType)
    ) {
      throw new FileFormatValidationError(
        "MIME_MISMATCH",
        FILE_VALIDATION_MESSAGES.MIME_MISMATCH
      );
    }
    if (renamed) {
      return true;
    }
    const requested = validateFileFormat({
      fileName,
      mimeType: validated.requestedMimeType,
    });
    return requested.id === stored.id;
  }, fileRefusal).pipe(
    Effect.filterOrFail(
      (matches) => matches,
      () =>
        refuse(
          "INVALID_INPUT",
          "Uploaded file type does not match the stored object"
        )
    ),
    Effect.tapCause(() => deleteStoredObject(bg, destinationKey))
  );
  // The client told the type from the name, so a new name decides it again.
  const claimedCardType = renamed ? undefined : args.cardType;
  const additionalMetadata =
    typeof args.additionalMetadata === "object" &&
    args.additionalMetadata !== null &&
    !Array.isArray(args.additionalMetadata)
      ? { ...(args.additionalMetadata as Record<string, unknown>) }
      : {};
  return {
    additionalMetadata: {
      ...(isImageUpload
        ? dropClientImageDimensions(additionalMetadata)
        : additionalMetadata),
      ...(trustedImageFacts?.width && trustedImageFacts.height
        ? { height: trustedImageFacts.height, width: trustedImageFacts.width }
        : {}),
    },
    cardType: validated.markdown ? "text" : claimedCardType,
    content: validated.markdown ? outcome.data.content : args.content,
    fileKey: destinationKey,
    fileName,
    // The sent size was checked against the source; a BMP is stored as a PNG,
    // whose size differs.
    fileSize: trustedImageFacts
      ? trustedImageFacts.storedFileSize
      : args.fileSize,
    fileType: verifiedMimeType ?? args.fileType,
    storedFileSize: outcome.data.storedFileSize,
    storedFileType: storedMimeType,
  } satisfies UploadedCardArgs;
});

/** Runs in the transaction that makes a file's card. */
export type OnCardMade = (
  ctx: WriteContext,
  cardId: string
) => Effect.Effect<void>;

const makeUploadedCard = Effect.fn("uploads.makeCard")(function* (
  bg: BackgroundContext,
  args: FinalizeArgs,
  onMade?: OnCardMade
) {
  const stored = yield* storeUploadedFile(bg, args);
  const result = yield* bg
    .writing(
      Effect.fnUntraced(function* (ctx) {
        const pending = yield* readPendingCard(ctx, args.fileKey);
        if (pending?.cardId) {
          return { cardId: pending.cardId as string, copyUsed: false };
        }
        const { cardId } = yield* finalizeUploadedCard(ctx, {
          ...stored,
          ...(args.emailAttachment
            ? { emailAttachment: args.emailAttachment }
            : {}),
          notes: args.notes ?? undefined,
          source: args.source,
          tags: args.tags,
        });
        if (pending) {
          yield* markUploadCardMade(ctx, pending, cardId);
        }
        if (onMade) {
          yield* onMade(ctx, cardId);
        }
        // Clearing up must not cost the card, so it is undone on its own.
        yield* ctx
          .savepoint(consumeUploadSession(ctx, args.fileKey))
          .pipe(Effect.ignoreCause);
        return { cardId, copyUsed: true };
      })
    )
    .pipe(
      Effect.tapCause((cause) =>
        errorCode(thrownBy(cause)) === "IN_PROGRESS"
          ? Effect.void
          : deleteStoredObject(bg, stored.fileKey)
      )
    );
  if (!result.copyUsed) {
    yield* deleteStoredObject(bg, stored.fileKey);
  }
  return result.cardId;
});

/** The card already made from an upload, by whichever call got there first. */
const cardMadeFrom = (bg: BackgroundContext, sourceKey: string) =>
  pendingCardNow(bg, sourceKey).pipe(
    Effect.map((pending) => pending?.cardId as string | undefined)
  );

/**
 * The card of an uploaded file. The app and the backend may both ask, at the
 * same time or later: an upload that sent its `card` gets one card, and every
 * call answers it.
 */
export const finalizeUpload = Effect.fn("uploads.finalize")(function* (
  bg: BackgroundContext,
  args: FinalizeArgs,
  onMade?: OnCardMade
) {
  const made = yield* cardMadeFrom(bg, args.fileKey);
  if (made) {
    // The file may have been sent again since, unless it is still waiting to
    // be stored (`fileCards.ts`).
    yield* bg
      .writing(
        Effect.fnUntraced(function* (ctx) {
          const card = yield* ctx.docs.get<Doc<"cards">>(cards, made);
          if (!(card && awaitsFile(card))) {
            yield* consumeUploadSession(ctx, args.fileKey);
          }
        })
      )
      .pipe(Effect.ignoreCause);
    return { success: true as const, cardId: made };
  }
  const cardId = yield* makeUploadedCard(bg, args, onMade).pipe(
    // Another call may have made the card and cleared the file meanwhile.
    Effect.catchCause((cause) =>
      cardMadeFrom(bg, args.fileKey).pipe(
        Effect.flatMap((other) =>
          other ? Effect.succeed(other) : Effect.failCause(cause)
        )
      )
    )
  );
  return { success: true as const, cardId };
});
