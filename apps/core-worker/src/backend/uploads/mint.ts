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
import type { BackgroundContext } from "../background/context";
import { type CoreEnv, uploadUrl } from "../background/core";
import type { ReadError } from "../reads/appApi";
import {
  appError,
  checked,
  refuse,
  type WriteContext,
} from "../writes/context";

// A signed URL a client (or the Core Worker, for an email's attachment) PUTs
// a file to before its card exists: `mintPendingUpload` and
// `signPendingUpload` (`publicApi/uploads.ts`), with the free plan's check
// `ensureCardQuotaAvailable` (`card/quota.ts`). The file is checked and its
// pending key named inside the vault's write (`planPendingUpload`); the key
// is registered as the owner's in D1 and signed once that write is done,
// since both await. `mintPendingUpload` does all three for one file.

export const UPLOAD_URL_EXPIRES_IN_SECONDS = 60 * 10;

/** What a shared file check threw, as the refusal the apps show. */
export const fileRefusal = (error: unknown): ReadError | null => {
  if (error instanceof FileFormatValidationError) {
    return refuse(fileUploadErrorCode(error), error.message);
  }
  if (error instanceof MarkdownContentError) {
    return refuse(error.code, error.message);
  }
  return null;
};

export const validateUploadRequest = (args: {
  fileName: string;
  fileSize: number;
  mimeType: string;
}) =>
  checked(() => {
    const validated = validateUploadFile(args);
    if (isMarkdownFileName(validated.fileName)) {
      validateMarkdownByteLength(args.fileSize);
    }
    return validated;
  }, fileRefusal);

export const ensureCardQuotaAvailable = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<void, ReadError> {
  if (ctx.account.deleting) {
    return yield* Effect.fail(
      refuse(
        "ACCOUNT_DELETION_IN_PROGRESS",
        "Account deletion is already in progress"
      )
    );
  }
  if (ctx.account.hasPremium) {
    return;
  }
  if (!(yield* readFreeCardAllowance(ctx)).canCreateCard) {
    return yield* Effect.fail(
      appError({
        code: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
        message: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
      })
    );
  }
});

export interface PendingUpload {
  fileName: string;
  key: string;
}

export const planPendingUpload = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: { fileName: string; fileSize: number; mimeType: string }
): Effect.fn.Return<PendingUpload, ReadError> {
  const { fileName } = yield* validateUploadRequest(args);
  yield* ensureCardQuotaAvailable(ctx);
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
});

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

export const pendingUploadRegistered = Effect.fn("uploads.registerPending")(
  function* (bg: BackgroundContext, key: string) {
    const registered = yield* registerOwnedObject(bg, {
      key,
      userId: bg.teakUserId,
    });
    if (!registered) {
      return yield* Effect.fail(new Error("account_storage_write_denied"));
    }
  }
);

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
