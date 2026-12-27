import type { Value } from "@teak/api/appApi/wireValue";
import { parsePublicApiBody } from "@teak/api/bodies";
import type { PublicApiOperationId } from "@teak/api/contract";
import { type CardType, cardTypes } from "@teak/shared/constants";
import { MAX_FILE_SIZE } from "@teak/shared/fileFormats";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  isMarkdownFileName,
  MARKDOWN_CONTENT_MAX_BYTES,
} from "@teak/shared/markdown";
import {
  PAGE_SNAPSHOT_MAX_BYTES,
  PAGE_SNAPSHOT_ROLE,
} from "@teak/shared/pageArchive";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import { type Cause, Effect, Schema } from "effect";
import { type AccountWrites, accountWrite } from "../account/context";
import { thrownBy } from "../background/causeMessage";
import { isCoreConfigured, uploadUrl } from "../background/core";
import type { CreateFileCardPayload } from "../cards/v1/payloads";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { ReadError } from "../reads/appApi";
import { V1Error } from "../reads/v1/envelope";
import { appError, refuse } from "../writes/context";
import { spendLimit } from "../writes/rateLimits";
import { validateUploadRequest } from "./fileChecks";
import { finalizeUpload } from "./finalize";
import {
  ensureCardQuotaAvailable,
  mintPendingUpload,
  pendingUploadRegistered,
} from "./mint";
import { madeCardFields, v1Background } from "./owner";
import { uploadCardPlan } from "./pendingCards";

// Uploading a file into a card, as the apps do (`cards:uploadAndCreateCard`
// in `card/uploadCard.ts`, `cards:finalizeUploadedCard` in
// `card/uploadCardAction.ts`) and as `/v1` does (`POST /v1/uploads`, a file
// card from `POST /v1/cards`, `POST /v1/page-snapshots/upload` in
// `publicApi/uploads.ts` and `publicApi/pageSnapshots.ts`). The checks, the
// pending key's ownership and the finalize itself are the shared upload core
// (src/backend/uploads).

const cardType = Schema.Literals(cardTypes as unknown as [string, ...string[]]);

const PAGE_SNAPSHOT_CONTENT_TYPE = "application/gzip";
const SNAPSHOT_URL_EXPIRES_IN_SECONDS = 60 * 10;

const refusalOf = (error: unknown) =>
  error instanceof ReadError && error.data && typeof error.data === "object"
    ? (error.data as { code?: string; message?: string })
    : null;

interface FailedUpload {
  error?: string;
  errorCode?: string;
  success: false;
}

const failedAnswer =
  (fallback: string, needsCode: boolean) =>
  (cause: Cause.Cause<unknown>): Effect.Effect<FailedUpload> => {
    const error = thrownBy(cause);
    const refusal = refusalOf(error);
    return Effect.succeed(
      refusal && (refusal.code || !needsCode)
        ? { success: false, errorCode: refusal.code, error: refusal.message }
        : {
            success: false,
            error: error instanceof Error ? error.message : fallback,
          }
    );
  };

const signedOut = Effect.succeed<FailedUpload>({
  success: false,
  error: "User must be authenticated",
});

/** `uploadAndCreateCard`: a signed URL for a file the app then finalizes. */
const uploadAndCreateCard = accountWrite(
  Schema.Struct({
    fileName: Schema.String,
    fileType: Schema.String,
    fileSize: Schema.Finite,
    cardType: cardType.pipe(Schema.optional),
    content: Schema.optional(Schema.String),
    additionalMetadata: Schema.optional(Schema.Any),
  }),
  (ctx, args) => {
    const bg = ctx.session && ctx.teakUserId ? ctx.background : undefined;
    if (!bg) {
      return signedOut;
    }
    return Effect.gen(function* () {
      const validated = yield* validateUploadRequest({
        fileName: args.fileName,
        fileSize: args.fileSize,
        mimeType: args.fileType,
      });
      if (
        args.cardType &&
        !isMarkdownFileName(validated.fileName) &&
        args.cardType !== validated.format.cardType
      ) {
        return yield* Effect.fail(
          refuse(
            "TYPE_MISMATCH",
            `Uploaded file does not match expected ${args.cardType} type`
          )
        );
      }
      yield* bg.writing(ensureCardQuotaAvailable);
      const key = buildCardObjectKey({
        envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
        userId: bg.teakUserId,
        cardId: FILES_PENDING_CARD_SEGMENT,
        role: "file",
        fileName: args.fileName,
      });
      if (!isCoreConfigured(bg.env)) {
        return yield* Effect.fail(new Error("files_worker_not_configured"));
      }
      yield* pendingUploadRegistered(bg, key);
      const signed = yield* uploadUrl(bg.env, {
        contentType: args.fileType || "application/octet-stream",
        key,
        size: args.fileSize,
      });
      return { success: true, uploadKey: signed.key, uploadUrl: signed.url };
    }).pipe(Effect.catchCause(failedAnswer("Failed to prepare upload", true)));
  }
);

const finalizeUploadedCard = accountWrite(
  Schema.Struct({
    additionalMetadata: Schema.optional(Schema.Any),
    cardType: cardType.pipe(Schema.optional),
    content: Schema.optional(Schema.String),
    fileEtag: Schema.optional(Schema.String),
    fileKey: Schema.String,
    fileName: Schema.String,
    fileSize: Schema.optional(Schema.Finite),
    fileType: Schema.optional(Schema.String),
    notes: Schema.optional(Schema.NullOr(Schema.String)),
    tags: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
    source: Schema.Literals(["web", "apple", "android", "share_intent"]).pipe(
      Schema.optional
    ),
  }),
  (ctx, args) => {
    const bg = ctx.session && ctx.teakUserId ? ctx.background : undefined;
    if (!bg) {
      return signedOut;
    }
    return finalizeUpload(bg, {
      ...args,
      cardType: args.cardType as CardType | undefined,
    }).pipe(Effect.catchCause(failedAnswer("Failed to create card", false)));
  }
);

export const UPLOAD_CARD_WRITES: AccountWrites = {
  "cards:uploadAndCreateCard": uploadAndCreateCard,
  "cards:finalizeUploadedCard": finalizeUploadedCard,
};

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

/** POST /v1/uploads (`generateUploadUrlForUser`). */
const createUpload: V1Write = Effect.fn("v1.createUpload")(function* (call) {
  const parsed = parsePublicApiBody("createUpload", call.body);
  if ("error" in parsed) {
    return yield* Effect.fail(invalid(parsed.error));
  }
  const { card, ...file } = parsed.body;
  const minted = yield* mintPendingUpload(
    v1Background(call),
    file,
    card && (yield* uploadCardPlan(file, card, call.cardSource))
  );
  return {
    status: 200,
    body: {
      expiresIn: minted.expiresIn,
      fileKey: minted.fileKey,
      maxFileSize: isMarkdownFileName(minted.fileName)
        ? MARKDOWN_CONTENT_MAX_BYTES
        : MAX_FILE_SIZE,
      method: "PUT",
      uploadUrl: minted.uploadUrl,
      ...madeCardFields(call.read.env, call.url, minted.cardId),
    },
  };
});

/** POST /v1/page-snapshots/upload (`createPageSnapshotUpload`). */
const createPageSnapshotUpload: V1Write = Effect.fn(
  "v1.createPageSnapshotUpload"
)(function* (call) {
  const parsed = parsePublicApiBody("createPageSnapshotUpload", call.body);
  if ("error" in parsed) {
    return yield* Effect.fail(invalid(parsed.error));
  }
  const { bytes } = parsed.body;
  if (bytes > PAGE_SNAPSHOT_MAX_BYTES) {
    return yield* Effect.fail(
      new V1Error(
        413,
        "PAGE_SNAPSHOT_TOO_LARGE",
        `A page snapshot can be at most ${PAGE_SNAPSHOT_MAX_BYTES} bytes`
      )
    );
  }
  const bg = v1Background(call);
  const key = yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      const allowed = yield* spendLimit(ctx, "pageSnapshotUploads", {
        key: ctx.teakUserId,
      });
      if (!allowed.ok) {
        return yield* Effect.fail(
          appError({
            code: "RATE_LIMITED",
            limit: RATE_LIMIT_CONFIG.pageSnapshotUploads.capacity,
            message: "Too many page snapshots. Try again in a minute.",
            retryAt: ctx.now + allowed.retryAfter,
          } as Value)
        );
      }
      return buildCardObjectKey({
        envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
        userId: ctx.teakUserId,
        cardId: FILES_PENDING_CARD_SEGMENT,
        role: PAGE_SNAPSHOT_ROLE,
      });
    })
  );
  yield* pendingUploadRegistered(bg, key).pipe(
    Effect.mapError((error) =>
      error instanceof Error && error.message === "account_storage_write_denied"
        ? refuse("FORBIDDEN", "This account can't store new files")
        : error
    )
  );
  const signed = yield* uploadUrl(bg.env, {
    contentType: PAGE_SNAPSHOT_CONTENT_TYPE,
    key,
    size: bytes,
    ttlSeconds: SNAPSHOT_URL_EXPIRES_IN_SECONDS,
  });
  return {
    status: 200,
    body: {
      expiresIn: SNAPSHOT_URL_EXPIRES_IN_SECONDS,
      fileKey: key,
      maxFileSize: PAGE_SNAPSHOT_MAX_BYTES,
      method: "PUT",
      uploadUrl: signed.url,
    },
  };
});

/**
 * A file card from `POST /v1/cards` (`finalizeUploadedCardForUser`), made
 * once the Core Worker has moved and checked the upload. Its answer carries
 * no `card`.
 */
export const createUploadedCardForV1 = (
  call: V1WriteCall,
  payload: CreateFileCardPayload
) =>
  finalizeUpload(v1Background(call), {
    additionalMetadata: payload.fileFacts,
    cardType: payload.cardType,
    content: payload.content,
    fileEtag: payload.fileEtag,
    fileKey: payload.fileKey,
    fileName: payload.fileName,
    fileSize: payload.fileSize,
    fileType: payload.mimeType,
    notes: payload.notes === null ? undefined : payload.notes,
    source: call.cardSource,
    tags: payload.tags,
  }).pipe(Effect.map((uploaded) => uploaded.cardId));

export const UPLOAD_CARD_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = { createUpload, createPageSnapshotUpload };
