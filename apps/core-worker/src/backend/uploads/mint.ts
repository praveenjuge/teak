import { CARD_ERROR_CODES, CARD_ERROR_MESSAGES } from "@teak/shared/constants";
import {
  FileFormatValidationError,
  fileUploadErrorCode,
  validateUploadFile,
} from "@teak/shared/fileFormats";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  isMarkdownFileName,
  MarkdownContentError,
  validateMarkdownByteLength,
} from "@teak/shared/markdown";
import { Effect } from "effect";
import { registerOwnedObject } from "../../workflows/cardProcessing/vault/ownership";
import { readFreeCardAllowance } from "../account/profile";
import { promised, runRejectingAsThrown } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { type CoreEnv, uploadUrl } from "../background/core";
import { appError, refuse, type WriteContext } from "../writes/context";

// A signed URL a client (or the Core Worker, for an email's attachment) PUTs
// a file to before its card exists: `mintPendingUpload` and
// `signPendingUpload` (`publicApi/uploads.ts`), with the free plan's check
// `ensureCardQuotaAvailable` (`card/quota.ts`). The file is checked and its
// pending key named inside the vault's write (`planPendingUpload`); the key
// is registered as the owner's in D1 and signed once that write is done,
// since both await. `mintPendingUpload` does all three for one file.

export const UPLOAD_URL_EXPIRES_IN_SECONDS = 60 * 10;

/** `validateUploadRequest`: Teak takes the file, by name, type and size. */
export const validateUploadRequest = (args: {
  fileName: string;
  fileSize: number;
  mimeType: string;
}) => {
  try {
    const validated = validateUploadFile(args);
    if (isMarkdownFileName(validated.fileName)) {
      validateMarkdownByteLength(args.fileSize);
    }
    return validated;
  } catch (error) {
    if (error instanceof FileFormatValidationError) {
      throw refuse(fileUploadErrorCode(error), error.message);
    }
    if (error instanceof MarkdownContentError) {
      throw refuse(error.code, error.message);
    }
    throw error;
  }
};

/**
 * `ensureCardQuotaAvailable`: a free account at its card limit is refused
 * before anything is uploaded; Pro (or billing off) always passes.
 */
export const ensureCardQuotaAvailable = (ctx: WriteContext): void => {
  if (ctx.account.deleting) {
    throw refuse(
      "ACCOUNT_DELETION_IN_PROGRESS",
      "Account deletion is already in progress"
    );
  }
  if (ctx.account.hasPremium) {
    return;
  }
  if (!readFreeCardAllowance(ctx).canCreateCard) {
    throw appError({
      code: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
      message: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
    });
  }
};

export interface PendingUpload {
  /** The file's name as Teak keeps it. */
  fileName: string;
  key: string;
}

/**
 * `mintPendingUpload`'s checks, in a write: the file and the plan, and the
 * pending key it goes to. Throws a refusal with the app's codes.
 */
export const planPendingUpload = (
  ctx: WriteContext,
  args: { fileName: string; fileSize: number; mimeType: string }
): PendingUpload => {
  const { fileName } = validateUploadRequest(args);
  ensureCardQuotaAvailable(ctx);
  return {
    fileName,
    key: buildCardObjectKey({
      envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
      userId: ctx.teakUserId,
      cardId: FILES_PENDING_CARD_SEGMENT,
      role: "file",
      fileName,
    }),
  };
};

/** `signPendingUpload`: the URL to PUT the file to, for ten minutes. */
export const signPendingUpload = (
  env: CoreEnv,
  args: { fileSize: number; key: string; mimeType: string }
) =>
  uploadUrl(env, {
    contentType: args.mimeType || "application/octet-stream",
    key: args.key,
    size: args.fileSize,
    ttlSeconds: UPLOAD_URL_EXPIRES_IN_SECONDS,
  }).pipe(
    Effect.map((signed) => ({
      expiresIn: UPLOAD_URL_EXPIRES_IN_SECONDS,
      fileKey: signed.key,
      uploadUrl: signed.url,
    }))
  );

/** `ensureObjectOwnership` for a pending key a write planned. */
export const pendingUploadRegistered = Effect.fn("uploads.registerPending")(
  function* (bg: BackgroundContext, key: string) {
    const registered = yield* promised(() =>
      registerOwnedObject(bg, { key, userId: bg.teakUserId })
    );
    if (!registered) {
      return yield* Effect.fail(new Error("account_storage_write_denied"));
    }
  }
);

/** `pendingUploadRegistered` as a Promise. */
export const registerPendingUpload = (
  bg: BackgroundContext,
  key: string
): Promise<void> => runRejectingAsThrown(pendingUploadRegistered(bg, key));

/** `mintPendingUpload`: checks, registers and signs one file's upload. */
export const mintPendingUpload = Effect.fn("uploads.mintPending")(function* (
  bg: BackgroundContext,
  args: { fileName: string; fileSize: number; mimeType: string }
) {
  const planned = yield* bg.writing((ctx) => planPendingUpload(ctx, args));
  yield* pendingUploadRegistered(bg, planned.key);
  const signed = yield* signPendingUpload(bg.env, {
    ...args,
    key: planned.key,
  });
  return { fileName: planned.fileName, ...signed };
});
