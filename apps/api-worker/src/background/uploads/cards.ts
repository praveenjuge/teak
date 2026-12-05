import { type CardType, cardTypes } from "@teak/convex/shared/constants";
import { MAX_FILE_SIZE } from "@teak/convex/shared/fileFormats";
import {
  isMarkdownFileName,
  MARKDOWN_CONTENT_MAX_BYTES,
} from "@teak/convex/shared/markdown";
import {
  PAGE_SNAPSHOT_MAX_BYTES,
  PAGE_SNAPSHOT_ROLE,
} from "@teak/convex/shared/pageArchive";
import { parsePublicApiBody } from "@teak/convex/shared/publicApiBodies";
import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import { RATE_LIMIT_CONFIG } from "@teak/convex/shared/rateLimits";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  parseFilesKeyPrefix,
} from "@teak/files-protocol";
import type { Value } from "convex/values";
import { z } from "zod";
import { ReadError } from "../../reads/appApi";
import { V1Error } from "../../reads/v1/envelope";
import { type AccountWrites, accountWrite } from "../../writes/account/context";
import { convexError, refuse } from "../../writes/context";
import { spendLimit } from "../../writes/rateLimits";
import { finalizeForUser } from "../../writes/uploads/finalize";
import {
  ensureCardQuotaAvailable,
  mintPendingUpload,
  registerPendingUpload,
  validateUploadRequest,
} from "../../writes/uploads/mint";
import type { V1Write, V1WriteCall } from "../../writes/v1/cards";
import type { CreateFileCardPayload } from "../../writes/v1/payloads";
import { isCoreConfigured, signedUploadUrl } from "../core";
import { v1Background } from "./owner";

// Uploading a file into a card, as the apps do (`cards:uploadAndCreateCard`
// in `card/uploadCard.ts`, `cards:finalizeUploadedCard` in
// `card/uploadCardAction.ts`) and as `/v1` does (`POST /v1/uploads`, a file
// card from `POST /v1/cards`, `POST /v1/page-snapshots/upload` in
// `publicApi/uploads.ts` and `publicApi/pageSnapshots.ts`). The checks, the
// pending key's ownership and the finalize itself are the shared upload core
// (src/writes/uploads).

const cardType = z.enum(cardTypes as unknown as [string, ...string[]]);

/** `PAGE_SNAPSHOT_CONTENT_TYPE`. */
const PAGE_SNAPSHOT_CONTENT_TYPE = "application/gzip";
/** `UPLOAD_URL_EXPIRES_IN_SECONDS` for a page snapshot. */
const SNAPSHOT_URL_EXPIRES_IN_SECONDS = 60 * 10;

/** A refusal's `{ code, message }`, as the upload answers report one. */
const refusalOf = (error: unknown) =>
  error instanceof ReadError && error.data && typeof error.data === "object"
    ? (error.data as { code?: string; message?: string })
    : null;

/** `uploadAndCreateCard`: a signed URL for a file the app then finalizes. */
const uploadAndCreateCard = accountWrite(
  z.strictObject({
    fileName: z.string(),
    fileType: z.string(),
    fileSize: z.number(),
    cardType: cardType.optional(),
    content: z.string().optional(),
    additionalMetadata: z.any().optional(),
  }),
  async (ctx, args) => {
    const bg = ctx.session && ctx.teakUserId ? ctx.background : undefined;
    if (!bg) {
      return { success: false, error: "User must be authenticated" };
    }
    try {
      const validated = validateUploadRequest({
        fileName: args.fileName,
        fileSize: args.fileSize,
        mimeType: args.fileType,
      });
      if (
        args.cardType &&
        !isMarkdownFileName(validated.fileName) &&
        args.cardType !== validated.format.cardType
      ) {
        throw refuse(
          "TYPE_MISMATCH",
          `Uploaded file does not match expected ${args.cardType} type`
        );
      }
      await bg.write(ensureCardQuotaAvailable);
      const key = buildCardObjectKey({
        envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
        userId: bg.teakUserId,
        cardId: FILES_PENDING_CARD_SEGMENT,
        role: "file",
        fileName: args.fileName,
      });
      if (!isCoreConfigured(bg.env)) {
        throw new Error("files_worker_not_configured");
      }
      await registerPendingUpload(bg, key);
      const signed = await signedUploadUrl(bg.env, {
        contentType: args.fileType || "application/octet-stream",
        key,
        size: args.fileSize,
      });
      return { success: true, uploadKey: signed.key, uploadUrl: signed.url };
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.code) {
        return {
          success: false,
          errorCode: refusal.code,
          error: refusal.message,
        };
      }
      return {
        success: false,
        error:
          error instanceof Error ? error.message : "Failed to prepare upload",
      };
    }
  }
);

/** `finalizeUploadedCard`: the uploaded file becomes a card. */
const finalizeUploadedCard = accountWrite(
  z.strictObject({
    additionalMetadata: z.any().optional(),
    cardType: cardType.optional(),
    content: z.string().optional(),
    fileEtag: z.string().optional(),
    fileKey: z.string(),
    fileName: z.string(),
    fileSize: z.number().optional(),
    fileType: z.string().optional(),
    notes: z.string().nullable().optional(),
    tags: z.array(z.string()).optional(),
    source: z.enum(["web", "apple", "android", "share_intent"]).optional(),
  }),
  async (ctx, args) => {
    const bg = ctx.session && ctx.teakUserId ? ctx.background : undefined;
    if (!bg) {
      return { success: false, error: "User must be authenticated" };
    }
    try {
      return await finalizeForUser(bg, {
        ...args,
        cardType: args.cardType as CardType | undefined,
      });
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) {
        return {
          success: false,
          errorCode: refusal.code,
          error: refusal.message,
        };
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : "Failed to create card",
      };
    }
  }
);

export const UPLOAD_CARD_WRITES: AccountWrites = {
  "cards:uploadAndCreateCard": uploadAndCreateCard,
  "cards:finalizeUploadedCard": finalizeUploadedCard,
};

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

/** POST /v1/uploads (`generateUploadUrlForUser`). */
const createUpload: V1Write = async (call) => {
  const parsed = parsePublicApiBody("createUpload", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const minted = await mintPendingUpload(v1Background(call), parsed.body);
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
    },
  };
};

/** POST /v1/page-snapshots/upload (`createPageSnapshotUpload`). */
const createPageSnapshotUpload: V1Write = async (call) => {
  const parsed = parsePublicApiBody("createPageSnapshotUpload", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const { bytes } = parsed.body;
  if (bytes > PAGE_SNAPSHOT_MAX_BYTES) {
    throw new V1Error(
      413,
      "PAGE_SNAPSHOT_TOO_LARGE",
      `A page snapshot can be at most ${PAGE_SNAPSHOT_MAX_BYTES} bytes`
    );
  }
  const bg = v1Background(call);
  const key = await bg.write((ctx) => {
    const allowed = spendLimit(ctx, "pageSnapshotUploads", {
      key: ctx.teakUserId,
    });
    if (!allowed.ok) {
      throw convexError({
        code: "RATE_LIMITED",
        limit: RATE_LIMIT_CONFIG.pageSnapshotUploads.capacity,
        message: "Too many page snapshots. Try again in a minute.",
        retryAt: ctx.now + allowed.retryAfter,
      } as Value);
    }
    return buildCardObjectKey({
      envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
      userId: ctx.teakUserId,
      cardId: FILES_PENDING_CARD_SEGMENT,
      role: PAGE_SNAPSHOT_ROLE,
    });
  });
  try {
    await registerPendingUpload(bg, key);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "account_storage_write_denied"
    ) {
      throw refuse("FORBIDDEN", "This account can't store new files");
    }
    throw error;
  }
  const signed = await signedUploadUrl(bg.env, {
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
};

/**
 * A file card from `POST /v1/cards` (`finalizeUploadedCardForUser`), made
 * once the Core Worker has moved and checked the upload. Its answer carries
 * no `card`, as Convex's doesn't.
 */
export const createUploadedCardForV1 = async (
  call: V1WriteCall,
  payload: CreateFileCardPayload
): Promise<string> => {
  const uploaded = await finalizeForUser(v1Background(call), {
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
  });
  return uploaded.cardId;
};

export const UPLOAD_CARD_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = { createUpload, createPageSnapshotUpload };
