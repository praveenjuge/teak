import type { Value } from "@teak/api/appApi/value";
import { parsePublicApiBody } from "@teak/api/bodies";
import type { PublicApiOperationId } from "@teak/api/contract";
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
import { Effect } from "effect";
import { uploadUrl } from "../background/core";
import type { CreateFileCardPayload } from "../cards/v1/payloads";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { V1Error } from "../reads/v1/envelope";
import { appError, refuse } from "../writes/context";
import { spendLimit } from "../writes/rateLimits";
import { finalizeUpload, type OnCardMade } from "./finalize";
import { mintPendingUpload, pendingUploadRegistered } from "./mint";
import { madeCardFields, v1Background } from "./owner";
import { uploadCardPlan } from "./pendingCards";

// Uploading a file into a card, as the apps do (`cards:uploadAndCreateCard`
// in `card/uploadCard.ts`, `cards:finalizeUploadedCard` in
// `card/uploadCardAction.ts`) and as `/v1` does (`POST /v1/uploads`, a file
// card from `POST /v1/cards`, `POST /v1/page-snapshots/upload` in
// `publicApi/uploads.ts` and `publicApi/pageSnapshots.ts`). The checks, the
// pending key's ownership and the finalize itself are the shared upload core
// (src/backend/uploads).

const PAGE_SNAPSHOT_CONTENT_TYPE = "application/gzip";
const SNAPSHOT_URL_EXPIRES_IN_SECONDS = 60 * 10;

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
  payload: CreateFileCardPayload,
  onMade: OnCardMade
) =>
  finalizeUpload(
    v1Background(call),
    {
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
    },
    onMade
  ).pipe(Effect.map((uploaded) => uploaded.cardId));

export const UPLOAD_CARD_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = { createUpload, createPageSnapshotUpload };
