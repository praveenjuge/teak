import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import { parsePublicApiBody } from "@teak/shared/publicApiBodies";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import {
  THUMBNAIL_ERROR_MESSAGES,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_UNDO_WINDOW_MS,
  toThumbnailMimeType,
} from "@teak/shared/thumbnails";
import type { Value } from "@teak/shared/wireValue";
import { z } from "zod";
import type { FilesFinalizeImageResult } from "../../../protocol";
import { isTeakApp } from "../../auth/v1Caller";
import { documentId, ReadError } from "../../reads/appApi";
import { type V1Answer, V1Error } from "../../reads/v1/envelope";
import { cards } from "../../vault/schema";
import { type AccountWrites, accountWrite } from "../../writes/account/context";
import { type AppWrites, appWrite } from "../../writes/appWrite";
import { patchCard } from "../../writes/cards/cardWrites";
import {
  appError,
  errorCode,
  refuse,
  type WriteContext,
} from "../../writes/context";
import { queueBackendEvent, queueObjectDeletion } from "../../writes/outbox";
import { checkLimit, spendLimit } from "../../writes/rateLimits";
import type { VaultTasks } from "../../writes/taskTypes";
import { registerPendingUpload } from "../../writes/uploads/mint";
import {
  cardAnswer,
  loadCard,
  type V1Write,
  type V1WriteCall,
} from "../../writes/v1/cards";
import type { BackgroundContext } from "../context";
import { callCoreOp, isCoreConfigured, signedUploadUrl } from "../core";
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
/** The vault task that deletes a replaced image (`deleteReplacedThumbnail`). */
export const DELETE_REPLACED_THUMBNAIL_TASK = "uploads.deleteReplacedThumbnail";

const userPrefix = (env: WriteContext["env"], userId: string) =>
  filesCardKeyPrefix(parseFilesKeyPrefix(env.R2_KEY_PREFIX), userId);

/** `buildPendingThumbnailKey`. */
const pendingThumbnailKey = (ctx: WriteContext, cardId: string) =>
  buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    userId: ctx.teakUserId,
    cardId: FILES_PENDING_CARD_SEGMENT,
    role: THUMBNAIL_PENDING_ROLE,
    fileName: `card-${cardId}`,
  });

/** `isPendingThumbnailKeyFor`: an upload this card's own upload URL made. */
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

/** `assertReplaceable`: the caller's link card, outside Trash. */
const replaceableCard = (ctx: WriteContext, cardId: string): CardDoc => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  if (card.isDeleted) {
    throw refuse(
      "CONFLICT",
      "Restore this card from Trash before changing its image"
    );
  }
  if (card.type !== "link") {
    throw refuse("TYPE_MISMATCH", "Only link cards have an image to replace");
  }
  return card;
};

const checkUploadRequest = (mimeType: string, fileSize: number): string => {
  const mime = toThumbnailMimeType(mimeType);
  if (!mime) {
    throw refuse("UNSUPPORTED_TYPE", THUMBNAIL_ERROR_MESSAGES.unsupported);
  }
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    throw refuse(
      "INVALID_INPUT",
      "fileSize must be a positive whole number of bytes"
    );
  }
  if (fileSize > THUMBNAIL_MAX_BYTES) {
    throw refuse("FILE_TOO_LARGE", THUMBNAIL_ERROR_MESSAGES.tooLarge);
  }
  return mime;
};

const rateLimited = (ctx: WriteContext, retryAfter?: number) =>
  appError({
    code: "RATE_LIMITED",
    message: THUMBNAIL_ERROR_MESSAGES.rateLimited,
    limit: RATE_LIMIT_CONFIG.thumbnailReplace.capacity,
    ...(typeof retryAfter === "number"
      ? { retryAt: ctx.now + retryAfter }
      : {}),
  } as Value);

/** `consumeThumbnailChange`. */
const consumeThumbnailChange = (ctx: WriteContext) => {
  const result = spendLimit(ctx, "thumbnailReplace", { key: ctx.teakUserId });
  if (!result.ok) {
    throw rateLimited(ctx, result.retryAfter);
  }
};

/** `createThumbnailUploadUrlHandler`: a URL to PUT the new image to. */
const createThumbnailUploadUrl = async (
  bg: BackgroundContext,
  args: { cardId: string; fileSize: number; mimeType: string }
) => {
  const { contentType, key } = await bg.write((ctx) => {
    replaceableCard(ctx, args.cardId);
    const checked = checkUploadRequest(args.mimeType, args.fileSize);
    const allowed = checkLimit(ctx, "thumbnailReplace", {
      key: ctx.teakUserId,
    });
    if (!allowed.ok) {
      throw rateLimited(ctx, allowed.retryAfter);
    }
    return { contentType: checked, key: pendingThumbnailKey(ctx, args.cardId) };
  });
  await registerPendingUpload(bg, key);
  const signed = await signedUploadUrl(bg.env, {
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
};

type ThumbnailChange =
  | { changeId: string; status: "written"; undoUntil: number }
  | { status: "accountDeleting" };

/** `changeThumbnail`: the new image (or none), the old one kept for Undo. */
const changeThumbnail = (
  ctx: WriteContext,
  card: CardDoc,
  next: ThumbnailOverride | undefined
): ThumbnailChange => {
  const changeId = crypto.randomUUID();
  const deleteAfter = ctx.now + THUMBNAIL_UNDO_WINDOW_MS;
  const previous = card.thumbnailOverride ?? null;
  const patched = patchCard(ctx, card._id, {
    thumbnailOverride: next,
    previousThumbnailOverride: { override: previous, changeId, deleteAfter },
    thumbnailChangeId: changeId,
    updatedAt: ctx.now,
  });
  if (!patched) {
    return { status: "accountDeleting" };
  }
  if (previous) {
    ctx.later(THUMBNAIL_UNDO_WINDOW_MS, DELETE_REPLACED_THUMBNAIL_TASK, {
      cardId: card._id,
      storageKey: previous.storageKey,
    });
  }
  return { status: "written", changeId, undoUntil: deleteAfter };
};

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
  callCoreOp(bg.env, (core) => core.deleteObject({ key })).catch(
    () => undefined
  );

/** `setThumbnailForUser`: the uploaded image becomes the card's. */
const setThumbnail = async (
  bg: BackgroundContext,
  { cardId, fileKey }: { cardId: string; fileKey: string }
): Promise<{ changeId: string; undoUntil: number }> => {
  if (!isPendingThumbnailKeyFor(bg.env, bg.teakUserId, cardId, fileKey)) {
    throw refuse("NOT_FOUND", "Upload not found");
  }
  if (!isCoreConfigured(bg.env)) {
    throw new Error("files_worker_not_configured");
  }
  // `reserveThumbnailChange`.
  await bg.write((ctx) => {
    replaceableCard(ctx, cardId);
    consumeThumbnailChange(ctx);
  });
  const destinationKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
    userId: bg.teakUserId,
    cardId,
    role: THUMBNAIL_ROLE,
  });
  await registerPendingUpload(bg, destinationKey);
  const outcome = await callCoreOp(
    bg.env,
    (core) => core.finalizeImageUpload({ destinationKey, sourceKey: fileKey }),
    { declineCodes: ["CONFLICT"] }
  );
  if (outcome.kind !== "ok") {
    if (outcome.code === "NOT_FOUND") {
      throw refuse("NOT_FOUND", "Upload not found");
    }
    throw outcome.code === "PAYLOAD_TOO_LARGE"
      ? refuse("FILE_TOO_LARGE", THUMBNAIL_ERROR_MESSAGES.tooLarge)
      : refuse("INVALID_INPUT", THUMBNAIL_ERROR_MESSAGES.unreadable);
  }
  const facts = outcome.data;
  const refusal = refuseDecodedImage(facts);
  if (refusal) {
    await deleteFinalizedObject(bg, destinationKey);
    throw refuse(refusal[0], refusal[1]);
  }
  try {
    // `applyThumbnailOverride`.
    const result = await bg.write((ctx) => {
      const card = replaceableCard(ctx, cardId);
      const change = changeThumbnail(ctx, card, {
        storageKey: destinationKey,
        width: facts.width as number,
        height: facts.height as number,
        updatedAt: ctx.now,
      });
      if (change.status === "written") {
        queueObjectDeletion(ctx, fileKey);
      }
      return change;
    });
    if (result.status !== "written") {
      throw new Error("thumbnail_override_not_applied");
    }
    return { changeId: result.changeId, undoUntil: result.undoUntil };
  } catch (error) {
    await deleteFinalizedObject(bg, destinationKey);
    throw error;
  }
};

/** `resetThumbnailHandler`: back to the page's own image. */
const resetThumbnail = (ctx: WriteContext, cardId: string) => {
  const card = replaceableCard(ctx, cardId);
  if (!card.thumbnailOverride) {
    return { changeId: null, undoUntil: null };
  }
  consumeThumbnailChange(ctx);
  const result = changeThumbnail(ctx, card, undefined);
  return result.status === "written"
    ? { changeId: result.changeId, undoUntil: result.undoUntil }
    : { changeId: null, undoUntil: null };
};

/** `undoThumbnailChangeHandler`: the image before the last change, while Undo lasts. */
const undoThumbnailChange = (
  ctx: WriteContext,
  { cardId, changeId }: { cardId: string; changeId: string }
) => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId) {
    throw refuse("NOT_FOUND", "Card not found");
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
  const patched = patchCard(ctx, cardId, {
    thumbnailOverride: previous.override ?? undefined,
    previousThumbnailOverride: undefined,
    thumbnailChangeId: undefined,
    updatedAt: ctx.now,
  });
  if (!patched) {
    return expired;
  }
  if (newer) {
    ctx.later(0, DELETE_REPLACED_THUMBNAIL_TASK, {
      cardId,
      storageKey: newer.storageKey,
    });
  }
  return { status: "restored" as const };
};

/** `deleteReplacedThumbnail`: an image no longer shown nor kept for Undo goes. */
const deleteReplacedThumbnail = (
  ctx: WriteContext,
  { cardId, storageKey }: { cardId: string; storageKey: string }
) => {
  if (!isCardThumbnailKey(cardId, storageKey)) {
    return;
  }
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const kept = card?.previousThumbnailOverride;
  if (
    card?.thumbnailOverride?.storageKey === storageKey ||
    (kept?.override?.storageKey === storageKey && kept.deleteAfter > ctx.now)
  ) {
    return;
  }
  queueObjectDeletion(ctx, storageKey);
  if (card && kept?.override?.storageKey === storageKey) {
    patchCard(ctx, cardId, { previousThumbnailOverride: undefined });
  }
};

export const THUMBNAIL_TASKS: VaultTasks = {
  [DELETE_REPLACED_THUMBNAIL_TASK]: deleteReplacedThumbnail,
};

const uploadArgs = z.strictObject({
  cardId: documentId(),
  fileSize: z.number(),
  mimeType: z.string(),
});

export const THUMBNAIL_APP_WRITES: AppWrites = {
  "card/thumbnailOverride:resetLinkThumbnail": appWrite(
    z.strictObject({ cardId: documentId() }),
    (ctx, { cardId }) => resetThumbnail(ctx, cardId)
  ),
  "card/thumbnailOverride:undoThumbnailChange": appWrite(
    z.strictObject({ cardId: documentId(), changeId: z.string() }),
    undoThumbnailChange
  ),
};

export const THUMBNAIL_ACCOUNT_WRITES: AccountWrites = {
  "card/thumbnailOverride:createThumbnailUploadUrl": accountWrite(
    uploadArgs,
    (ctx, args) => createThumbnailUploadUrl(ownerBackground(ctx), args)
  ),
  "card/thumbnailOverride:setLinkThumbnail": accountWrite(
    z.strictObject({ cardId: documentId(), fileKey: z.string() }),
    (ctx, args) => setThumbnail(ownerBackground(ctx), args)
  ),
};

/** `thumbnailErrorResponse`: an image too large answers 413. */
const thumbnailAnswer = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ReadError && errorCode(error) === "FILE_TOO_LARGE") {
      const { message } = error.data as { message?: unknown };
      throw new V1Error(413, "FILE_TOO_LARGE", String(message));
    }
    throw error;
  }
};

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

/** POST /v1/cards/{cardId}/thumbnail/upload. */
const createThumbnailUpload: V1Write = async (call) => {
  const card = loadCard(call, { includeDeleted: true });
  const parsed = parsePublicApiBody("createThumbnailUpload", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const upload = parsed.body;
  return {
    status: 200,
    body: await thumbnailAnswer(() =>
      createThumbnailUploadUrl(v1Background(call), {
        ...upload,
        cardId: card._id,
      })
    ),
  };
};

/**
 * `thumbnailCardResponse`: the card, Trash included, with the change to
 * undo (POST /v1/cards/{cardId}/thumbnail/undo), or null when nothing
 * changed.
 */
const changedCardAnswer = async (
  call: V1WriteCall,
  cardId: string,
  change: { changeId: string | null; undoUntil: number | null }
): Promise<V1Answer> => {
  const answer = await cardAnswer(call, cardId);
  return {
    ...answer,
    body: {
      ...answer.body,
      thumbnailChange:
        change.changeId === null || change.undoUntil === null
          ? null
          : { changeId: change.changeId, undoUntil: change.undoUntil },
    },
  };
};

/**
 * PUT /v1/cards/{cardId}/thumbnail. Teak's apps send their own analytics
 * events; the backend's are for API callers.
 */
const setCardThumbnail: V1Write = async (call) => {
  const card = loadCard(call, { includeDeleted: true });
  const parsed = parsePublicApiBody("setCardThumbnail", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const bg = v1Background(call);
  const change = await thumbnailAnswer(() =>
    setThumbnail(bg, { cardId: card._id, fileKey: parsed.body.fileKey })
  );
  if (!isTeakApp(call.cardSource)) {
    await bg.write((ctx) =>
      queueBackendEvent(ctx, "card_thumbnail_replaced", ctx.teakUserId, {
        source: "api",
      })
    );
  }
  return await changedCardAnswer(call, card._id, change);
};

/** DELETE /v1/cards/{cardId}/thumbnail. */
const resetCardThumbnail: V1Write = async (call) => {
  const card = loadCard(call, { includeDeleted: true });
  const bg = v1Background(call);
  const change = await thumbnailAnswer(() =>
    bg.write((ctx) => {
      const result = resetThumbnail(ctx, card._id);
      if (result.changeId && !isTeakApp(call.cardSource)) {
        queueBackendEvent(ctx, "card_thumbnail_reset", ctx.teakUserId, {});
      }
      return result;
    })
  );
  return await changedCardAnswer(call, card._id, change);
};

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
