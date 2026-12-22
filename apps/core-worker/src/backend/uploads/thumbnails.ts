import type { Doc } from "@teak/api/appApi/model";
import type { Value } from "@teak/api/appApi/wireValue";
import { parsePublicApiBody } from "@teak/api/bodies";
import type { PublicApiOperationId } from "@teak/api/contract";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import {
  THUMBNAIL_ERROR_MESSAGES,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_UNDO_WINDOW_MS,
  toThumbnailMimeType,
} from "@teak/shared/thumbnails";
import { Effect, Schema } from "effect";
import type { FilesFinalizeImageResult } from "../../protocol";
import { uuidUnsafe } from "../../services/crypto";
import { type AccountWrites, accountWrite } from "../account/context";
import { isTeakApp } from "../auth/v1Caller";
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { coreOp, isCoreConfigured, uploadUrl } from "../background/core";
import { patchCard } from "../cards/cardWrites";
import {
  cardAnswer,
  loadCard,
  type V1Write,
  type V1WriteCall,
} from "../cards/v1/writes";
import { DocumentId, ReadError } from "../reads/appApi";
import { type V1Answer, V1Error } from "../reads/v1/envelope";
import { cards } from "../vault/schema";
import { type AppWrites, appWrite } from "../writes/appWrite";
import {
  appError,
  errorCode,
  refuse,
  type WriteContext,
} from "../writes/context";
import { queueBackendEvent, queueObjectDeletion } from "../writes/outbox";
import { checkLimit, spendLimit } from "../writes/rateLimits";
import type { VaultTasks } from "../writes/taskTypes";
import { pendingUploadRegistered } from "./mint";
import { ownerBackground, v1Background } from "./owner";

// Replacing a link card's image with one the user uploads, and undoing it
// (`card/thumbnailOverride.ts`), as the apps do and as `/v1` does
// (`POST|PUT|DELETE /v1/cards/{cardId}/thumbnail[/upload]`). The replaced
// image stays two minutes for Undo; a vault task then deletes it.
//
// A vault task can't be canceled, so Undo doesn't cancel the deletion: the
// task finds the image back in use and leaves it.

type CardDoc = Doc<"cards">;
type ThumbnailOverride = NonNullable<CardDoc["thumbnailOverride"]>;

export const THUMBNAIL_ROLE = "thumbnail-override";
export const THUMBNAIL_PENDING_ROLE = "thumbnail-override-pending";
const UPLOAD_URL_EXPIRES_IN_SECONDS = 10 * 60;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const DELETE_REPLACED_THUMBNAIL_TASK = "uploads.deleteReplacedThumbnail";

const userPrefix = (env: WriteContext["env"], userId: string) =>
  filesCardKeyPrefix(parseFilesKeyPrefix(env.R2_KEY_PREFIX), userId);

const pendingThumbnailKey = (ctx: WriteContext, cardId: string) =>
  buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    userId: ctx.teakUserId,
    cardId: FILES_PENDING_CARD_SEGMENT,
    role: THUMBNAIL_PENDING_ROLE,
    fileName: `card-${cardId}`,
  });

const isPendingThumbnailKeyFor = (
  env: WriteContext["env"],
  userId: string,
  cardId: string,
  fileKey: string
): boolean => {
  const prefix = `${userPrefix(env, userId)}/${FILES_PENDING_CARD_SEGMENT}/${THUMBNAIL_PENDING_ROLE}/`;
  if (!fileKey.startsWith(prefix)) {
    return false;
  }
  const name = fileKey.slice(prefix.length);
  const suffix = `-card-${cardId}`;
  return (
    name.endsWith(suffix) &&
    UUID_PATTERN.test(name.slice(0, name.length - suffix.length))
  );
};

const isCardThumbnailKey = (cardId: string, key: string) =>
  key.includes(`/cards/${cardId}/${THUMBNAIL_ROLE}/`);

const replaceableCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<CardDoc, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }
  if (card.isDeleted) {
    return yield* Effect.fail(
      refuse(
        "CONFLICT",
        "Restore this card from Trash before changing its image"
      )
    );
  }
  if (card.type !== "link") {
    return yield* Effect.fail(
      refuse("TYPE_MISMATCH", "Only link cards have an image to replace")
    );
  }
  return card;
});

const checkUploadRequest = Effect.fnUntraced(function* (
  mimeType: string,
  fileSize: number
): Effect.fn.Return<string, ReadError> {
  const mime = toThumbnailMimeType(mimeType);
  if (!mime) {
    return yield* Effect.fail(
      refuse("UNSUPPORTED_TYPE", THUMBNAIL_ERROR_MESSAGES.unsupported)
    );
  }
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        "fileSize must be a positive whole number of bytes"
      )
    );
  }
  if (fileSize > THUMBNAIL_MAX_BYTES) {
    return yield* Effect.fail(
      refuse("FILE_TOO_LARGE", THUMBNAIL_ERROR_MESSAGES.tooLarge)
    );
  }
  return mime;
});

const rateLimited = (ctx: WriteContext, retryAfter?: number) =>
  appError({
    code: "RATE_LIMITED",
    message: THUMBNAIL_ERROR_MESSAGES.rateLimited,
    limit: RATE_LIMIT_CONFIG.thumbnailReplace.capacity,
    ...(typeof retryAfter === "number"
      ? { retryAt: ctx.now + retryAfter }
      : {}),
  } as Value);

const consumeThumbnailChange = Effect.fnUntraced(function* (ctx: WriteContext) {
  const result = yield* spendLimit(ctx, "thumbnailReplace", {
    key: ctx.teakUserId,
  });
  if (!result.ok) {
    return yield* Effect.fail(rateLimited(ctx, result.retryAfter));
  }
});

const createThumbnailUploadUrl = Effect.fn("thumbnails.createUploadUrl")(
  function* (
    bg: BackgroundContext,
    args: { cardId: string; fileSize: number; mimeType: string }
  ) {
    const { contentType, key } = yield* bg.writing(
      Effect.fnUntraced(function* (ctx) {
        yield* replaceableCard(ctx, args.cardId);
        const checked = yield* checkUploadRequest(args.mimeType, args.fileSize);
        const allowed = yield* checkLimit(ctx, "thumbnailReplace", {
          key: ctx.teakUserId,
        });
        if (!allowed.ok) {
          return yield* Effect.fail(rateLimited(ctx, allowed.retryAfter));
        }
        return {
          contentType: checked,
          key: pendingThumbnailKey(ctx, args.cardId),
        };
      })
    );
    yield* pendingUploadRegistered(bg, key);
    const signed = yield* uploadUrl(bg.env, {
      contentType,
      key,
      size: args.fileSize,
      ttlSeconds: UPLOAD_URL_EXPIRES_IN_SECONDS,
    });
    return {
      expiresIn: UPLOAD_URL_EXPIRES_IN_SECONDS,
      fileKey: key,
      maxFileSize: THUMBNAIL_MAX_BYTES,
      method: "PUT" as const,
      uploadUrl: signed.url,
    };
  }
);

type ThumbnailChange =
  | { changeId: string; status: "written"; undoUntil: number }
  | { status: "accountDeleting" };

const changeThumbnail = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  next: ThumbnailOverride | undefined
): Effect.fn.Return<ThumbnailChange> {
  const changeId = uuidUnsafe();
  const deleteAfter = ctx.now + THUMBNAIL_UNDO_WINDOW_MS;
  const previous = card.thumbnailOverride ?? null;
  const patched = yield* patchCard(ctx, card._id, {
    thumbnailOverride: next,
    previousThumbnailOverride: { override: previous, changeId, deleteAfter },
    thumbnailChangeId: changeId,
    updatedAt: ctx.now,
  });
  if (!patched) {
    return { status: "accountDeleting" };
  }
  if (previous) {
    yield* ctx.later(THUMBNAIL_UNDO_WINDOW_MS, DELETE_REPLACED_THUMBNAIL_TASK, {
      cardId: card._id,
      storageKey: previous.storageKey,
    });
  }
  return { status: "written", changeId, undoUntil: deleteAfter };
});

const refuseDecodedImage = (
  facts: FilesFinalizeImageResult
): readonly [string, string] | null => {
  if (!toThumbnailMimeType(facts.decodedFormat)) {
    return ["UNSUPPORTED_TYPE", THUMBNAIL_ERROR_MESSAGES.unsupported];
  }
  if (facts.storedFileSize > THUMBNAIL_MAX_BYTES) {
    return ["FILE_TOO_LARGE", THUMBNAIL_ERROR_MESSAGES.tooLarge];
  }
  if (!(facts.width && facts.height)) {
    return ["INVALID_INPUT", THUMBNAIL_ERROR_MESSAGES.unreadable];
  }
  return null;
};

const deleteFinalizedObject = (bg: BackgroundContext, key: string) =>
  coreOp(bg.env, (core) => core.deleteObject({ key })).pipe(Effect.ignore);

const setThumbnail = Effect.fn("thumbnails.set")(function* (
  bg: BackgroundContext,
  { cardId, fileKey }: { cardId: string; fileKey: string }
) {
  if (!isPendingThumbnailKeyFor(bg.env, bg.teakUserId, cardId, fileKey)) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Upload not found"));
  }
  if (!isCoreConfigured(bg.env)) {
    return yield* Effect.fail(new Error("files_worker_not_configured"));
  }
  yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      yield* replaceableCard(ctx, cardId);
      yield* consumeThumbnailChange(ctx);
    })
  );
  const destinationKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
    userId: bg.teakUserId,
    cardId,
    role: THUMBNAIL_ROLE,
  });
  yield* pendingUploadRegistered(bg, destinationKey);
  const outcome = yield* coreOp(
    bg.env,
    (core) => core.finalizeImageUpload({ destinationKey, sourceKey: fileKey }),
    { declineCodes: ["CONFLICT"] }
  );
  if (outcome.kind !== "ok") {
    if (outcome.code === "NOT_FOUND") {
      return yield* Effect.fail(refuse("NOT_FOUND", "Upload not found"));
    }
    return yield* Effect.fail(
      outcome.code === "PAYLOAD_TOO_LARGE"
        ? refuse("FILE_TOO_LARGE", THUMBNAIL_ERROR_MESSAGES.tooLarge)
        : refuse("INVALID_INPUT", THUMBNAIL_ERROR_MESSAGES.unreadable)
    );
  }
  const facts = outcome.data;
  const refusal = refuseDecodedImage(facts);
  if (refusal) {
    yield* deleteFinalizedObject(bg, destinationKey);
    return yield* Effect.fail(refuse(refusal[0], refusal[1]));
  }
  return yield* Effect.gen(function* () {
    const result = yield* bg.writing(
      Effect.fnUntraced(function* (ctx) {
        const card = yield* replaceableCard(ctx, cardId);
        const change = yield* changeThumbnail(ctx, card, {
          storageKey: destinationKey,
          width: facts.width as number,
          height: facts.height as number,
          updatedAt: ctx.now,
        });
        if (change.status === "written") {
          yield* queueObjectDeletion(ctx, fileKey);
        }
        return change;
      })
    );
    if (result.status !== "written") {
      return yield* Effect.fail(new Error("thumbnail_override_not_applied"));
    }
    return { changeId: result.changeId, undoUntil: result.undoUntil };
  }).pipe(Effect.onError(() => deleteFinalizedObject(bg, destinationKey)));
});

const resetThumbnail = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const card = yield* replaceableCard(ctx, cardId);
  if (!card.thumbnailOverride) {
    return { changeId: null, undoUntil: null };
  }
  yield* consumeThumbnailChange(ctx);
  const result = yield* changeThumbnail(ctx, card, undefined);
  return result.status === "written"
    ? { changeId: result.changeId, undoUntil: result.undoUntil }
    : { changeId: null, undoUntil: null };
});

const undoThumbnailChange = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, changeId }: { cardId: string; changeId: string }
) {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }
  const previous = card.previousThumbnailOverride;
  const expired = { status: "expired" as const, code: "UNDO_EXPIRED" as const };
  if (
    !previous ||
    card.thumbnailChangeId !== changeId ||
    previous.changeId !== changeId ||
    previous.deleteAfter <= ctx.now
  ) {
    return expired;
  }
  const newer = card.thumbnailOverride;
  const patched = yield* patchCard(ctx, cardId, {
    thumbnailOverride: previous.override ?? undefined,
    previousThumbnailOverride: undefined,
    thumbnailChangeId: undefined,
    updatedAt: ctx.now,
  });
  if (!patched) {
    return expired;
  }
  if (newer) {
    yield* ctx.later(0, DELETE_REPLACED_THUMBNAIL_TASK, {
      cardId,
      storageKey: newer.storageKey,
    });
  }
  return { status: "restored" as const };
});

const deleteReplacedThumbnail = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, storageKey }: { cardId: string; storageKey: string }
) {
  if (!isCardThumbnailKey(cardId, storageKey)) {
    return;
  }
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  const kept = card?.previousThumbnailOverride;
  if (
    card?.thumbnailOverride?.storageKey === storageKey ||
    (kept?.override?.storageKey === storageKey && kept.deleteAfter > ctx.now)
  ) {
    return;
  }
  yield* queueObjectDeletion(ctx, storageKey);
  if (card && kept?.override?.storageKey === storageKey) {
    yield* patchCard(ctx, cardId, { previousThumbnailOverride: undefined });
  }
});

export const THUMBNAIL_TASKS: VaultTasks = {
  [DELETE_REPLACED_THUMBNAIL_TASK]: deleteReplacedThumbnail,
};

const uploadArgs = Schema.Struct({
  cardId: DocumentId,
  fileSize: Schema.Finite,
  mimeType: Schema.String,
});

export const THUMBNAIL_APP_WRITES: AppWrites = {
  "card/thumbnailOverride:resetLinkThumbnail": appWrite(
    Schema.Struct({ cardId: DocumentId }),
    (ctx, { cardId }) => resetThumbnail(ctx, cardId)
  ),
  "card/thumbnailOverride:undoThumbnailChange": appWrite(
    Schema.Struct({ cardId: DocumentId, changeId: Schema.String }),
    undoThumbnailChange
  ),
};

export const THUMBNAIL_ACCOUNT_WRITES: AccountWrites = {
  "card/thumbnailOverride:createThumbnailUploadUrl": accountWrite(
    uploadArgs,
    Effect.fnUntraced(function* (ctx, args) {
      return yield* createThumbnailUploadUrl(yield* ownerBackground(ctx), args);
    })
  ),
  "card/thumbnailOverride:setLinkThumbnail": accountWrite(
    Schema.Struct({ cardId: DocumentId, fileKey: Schema.String }),
    Effect.fnUntraced(function* (ctx, args) {
      return yield* setThumbnail(yield* ownerBackground(ctx), args);
    })
  ),
};

/**
 * `thumbnailErrorResponse`: an image too large answers 413, whether the
 * refusal failed the program or was thrown inside a vault write.
 */
const thumbnailAnswer = <A, E>(
  work: Effect.Effect<A, E>
): Effect.Effect<A, E | V1Error> =>
  work.pipe(
    Effect.catchCause((cause): Effect.Effect<never, E | V1Error> => {
      const error = thrownBy(cause);
      if (error instanceof ReadError && errorCode(error) === "FILE_TOO_LARGE") {
        const { message } = error.data as { message?: unknown };
        return Effect.fail(new V1Error(413, "FILE_TOO_LARGE", String(message)));
      }
      return Effect.failCause(cause);
    })
  );

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

/** POST /v1/cards/{cardId}/thumbnail/upload. */
const createThumbnailUpload: V1Write = Effect.fn("v1.createThumbnailUpload")(
  function* (call) {
    const card = yield* loadCard(call, { includeDeleted: true });
    const parsed = parsePublicApiBody("createThumbnailUpload", call.body);
    if ("error" in parsed) {
      return yield* Effect.fail(invalid(parsed.error));
    }
    const upload = parsed.body;
    return {
      status: 200,
      body: yield* thumbnailAnswer(
        createThumbnailUploadUrl(v1Background(call), {
          ...upload,
          cardId: card._id,
        })
      ),
    };
  }
);

/**
 * `thumbnailCardResponse`: the card, Trash included, with the change to
 * undo (POST /v1/cards/{cardId}/thumbnail/undo), or null when nothing
 * changed.
 */
const changedCardAnswer = (
  call: V1WriteCall,
  cardId: string,
  change: { changeId: string | null; undoUntil: number | null }
) =>
  Effect.map(
    cardAnswer(call, cardId),
    (answer): V1Answer => ({
      ...answer,
      body: {
        ...answer.body,
        thumbnailChange:
          change.changeId === null || change.undoUntil === null
            ? null
            : { changeId: change.changeId, undoUntil: change.undoUntil },
      },
    })
  );

/**
 * PUT /v1/cards/{cardId}/thumbnail. Teak's apps send their own analytics
 * events; the backend's are for API callers.
 */
const setCardThumbnail: V1Write = Effect.fn("v1.setCardThumbnail")(
  function* (call) {
    const card = yield* loadCard(call, { includeDeleted: true });
    const parsed = parsePublicApiBody("setCardThumbnail", call.body);
    if ("error" in parsed) {
      return yield* Effect.fail(invalid(parsed.error));
    }
    const bg = v1Background(call);
    const change = yield* thumbnailAnswer(
      setThumbnail(bg, { cardId: card._id, fileKey: parsed.body.fileKey })
    );
    if (!isTeakApp(call.cardSource)) {
      yield* bg.writing((ctx) =>
        queueBackendEvent(ctx, "card_thumbnail_replaced", ctx.teakUserId, {
          source: "api",
        })
      );
    }
    return yield* changedCardAnswer(call, card._id, change);
  }
);

/** DELETE /v1/cards/{cardId}/thumbnail. */
const resetCardThumbnail: V1Write = Effect.fn("v1.resetCardThumbnail")(
  function* (call) {
    const card = yield* loadCard(call, { includeDeleted: true });
    const bg = v1Background(call);
    const change = yield* thumbnailAnswer(
      bg.writing(
        Effect.fnUntraced(function* (ctx) {
          const result = yield* resetThumbnail(ctx, card._id);
          if (result.changeId && !isTeakApp(call.cardSource)) {
            yield* queueBackendEvent(
              ctx,
              "card_thumbnail_reset",
              ctx.teakUserId,
              {}
            );
          }
          return result;
        })
      )
    );
    return yield* changedCardAnswer(call, card._id, change);
  }
);

export const THUMBNAIL_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = { createThumbnailUpload, setCardThumbnail, resetCardThumbnail };

export const THUMBNAIL_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {
  createThumbnailUpload: "Failed to prepare the upload",
  setCardThumbnail: "Failed to replace the image",
  resetCardThumbnail: "Failed to reset the image",
};
