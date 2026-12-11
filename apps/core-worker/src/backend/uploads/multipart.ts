import { MULTIPART_UPLOAD_THRESHOLD } from "@teak/shared/constants";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import { and, asc, desc, eq, isNull, lt } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { type AccountWrites, accountWrite } from "../account/context";
import { runRejectingAsThrown } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import {
  type CoreEnv,
  coreOp,
  isCoreConfigured,
  multipartPartUrl,
} from "../background/core";
import { DocumentId } from "../reads/appApi";
import { fileUploadSessions } from "../vault/schema";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { refuse, type WriteContext } from "../writes/context";
import {
  ensureCardQuotaAvailable,
  pendingUploadRegistered,
  validateUploadRequest,
} from "./mint";
import { ownerBackground } from "./owner";

// A large file's upload in parts (`fileUploads.ts`): the app asks for a
// session and a signed URL per part, records each part it PUT, and
// completes the upload, which the Core Worker joins into one object the
// app then finalizes into a card (`cards:finalizeUploadedCard`). A session
// lasts a day; the hourly sweep deletes expired ones
// (`cleanupExpiredUploadSessions`). An import's source uploads through a
// session too, one that names its job (`importJobId`); the import's own
// code (src/workflows/import/vault) starts, completes and expires it.

export type SessionDoc = Doc<"fileUploadSessions">;

/** `MULTIPART_PART_SIZE`. */
export const MULTIPART_PART_SIZE = 8 * 1024 * 1024;
/** `SESSION_TTL_MS`. */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** Expired sessions one sweep page handles (`EXPIRED_PAGE`). */
const EXPIRED_PAGE = 50;
/** Pages one sweep reads before it stops (`MAX_PAGES`). */
const MAX_PAGES = 100;

/** Opaque part ETags: R2's MD5s, or Miniflare's longer tokens. */
const ETAG_PATTERN = /^"?[A-Za-z0-9+/=_-]{1,512}"?$/u;

interface SessionResponse {
  partSize: number;
  partUrls: { partNumber: number; uploadUrl: string }[];
  sessionId: string;
  uploadedParts: number[];
  uploadKey: string;
}

const readSession = (ctx: Pick<WriteContext, "docs">, sessionId: string) =>
  ctx.docs.get<SessionDoc>(fileUploadSessions, sessionId);

/** `signMissingParts`: an upload URL for each part not yet recorded. */
const signMissingParts = (
  env: CoreEnv,
  session: Pick<
    SessionDoc,
    "fileSize" | "partSize" | "parts" | "sourceKey" | "uploadId"
  >
) => {
  const uploaded = new Set(session.parts.map((part) => part.partNumber));
  const count = Math.ceil(session.fileSize / session.partSize);
  return Effect.forEach(
    Array.from({ length: count }, (_, index) => index + 1).filter(
      (partNumber) => !uploaded.has(partNumber)
    ),
    (partNumber) =>
      multipartPartUrl(env, {
        key: session.sourceKey,
        partNumber,
        uploadId: session.uploadId,
      }).pipe(Effect.map((uploadUrl) => ({ partNumber, uploadUrl }))),
    { concurrency: "unbounded" }
  );
};

/** `findActiveSession`: the newest live session for the same file. */
const findActiveSession = (
  ctx: WriteContext,
  file: { fileLastModified: number; fileName: string; fileSize: number }
): SessionDoc | null => {
  const [session] = ctx.docs.decode<SessionDoc>(
    fileUploadSessions,
    ctx.docs
      .select(fileUploadSessions)
      .where(
        and(
          eq(fileUploadSessions.teakUserId, ctx.teakUserId),
          eq(fileUploadSessions.fileName, file.fileName),
          eq(fileUploadSessions.fileSize, file.fileSize),
          eq(fileUploadSessions.fileLastModified, file.fileLastModified),
          isNull(fileUploadSessions.importJobId)
        )
      )
      .orderBy(desc(fileUploadSessions.creationTime))
      .limit(1)
      .values()
  );
  return session &&
    ["uploading", "completed"].includes(session.status) &&
    session.expiresAt > ctx.now
    ? session
    : null;
};

/** `getSessionForUser`: the caller's session, or null. */
const sessionForOwner = (ctx: WriteContext, sessionId: string) => {
  const session = readSession(ctx, sessionId);
  return session?.teakUserId === ctx.teakUserId && !session.importJobId
    ? session
    : null;
};

const prepareArgs = Schema.Struct({
  fileName: Schema.String,
  fileSize: Schema.Finite,
  fileType: Schema.String,
  fileLastModified: Schema.Finite,
});

type PrepareArgs = typeof prepareArgs.Type;

/** `prepareMultipartUpload`: resumes the file's live session or starts one. */
const prepareMultipartUpload = Effect.fn("uploads.prepareMultipart")(function* (
  bg: BackgroundContext,
  args: PrepareArgs
) {
  validateUploadRequest({
    fileName: args.fileName,
    fileSize: args.fileSize,
    mimeType: args.fileType,
  });
  if (args.fileSize < MULTIPART_UPLOAD_THRESHOLD) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", "Multipart upload is reserved for large files")
    );
  }
  if (!isCoreConfigured(bg.env)) {
    return yield* Effect.fail(new Error("files_worker_not_configured"));
  }
  const existing = yield* bg.writing((ctx) => findActiveSession(ctx, args));
  if (existing) {
    const resumed: SessionResponse = {
      sessionId: existing._id,
      uploadKey: existing.sourceKey,
      partSize: existing.partSize,
      uploadedParts: existing.parts.map((part) => part.partNumber),
      partUrls: yield* signMissingParts(bg.env, existing),
    };
    return resumed;
  }
  const sourceKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
    userId: bg.teakUserId,
    cardId: FILES_PENDING_CARD_SEGMENT,
    role: "file",
    fileName: `${crypto.randomUUID()}-${args.fileName}`,
  });
  yield* pendingUploadRegistered(bg, sourceKey);
  const created = yield* coreOp(bg.env, (core) =>
    core.createMultipart({ key: sourceKey, contentType: args.fileType })
  );
  if (created.kind !== "ok") {
    return yield* Effect.fail(new Error("multipart_create_rejected"));
  }
  const { uploadId } = created.data;
  // `insertSession`.
  const sessionId = yield* bg
    .writing((ctx) => {
      ensureCardQuotaAvailable(ctx);
      return ctx.docs.insert(fileUploadSessions, {
        ...args,
        sourceKey,
        uploadId,
        teakUserId: ctx.teakUserId,
        createdAt: ctx.now,
        expiresAt: ctx.now + SESSION_TTL_MS,
        partSize: MULTIPART_PART_SIZE,
        parts: [],
        status: "uploading",
        updatedAt: ctx.now,
      });
    })
    .pipe(
      Effect.onError(() =>
        coreOp(bg.env, (core) =>
          core.abortMultipart({ key: sourceKey, uploadId })
        ).pipe(Effect.ignore)
      )
    );
  const started: SessionResponse = {
    sessionId,
    uploadKey: sourceKey,
    partSize: MULTIPART_PART_SIZE,
    uploadedParts: [],
    partUrls: yield* signMissingParts(bg.env, {
      fileSize: args.fileSize,
      partSize: MULTIPART_PART_SIZE,
      parts: [],
      sourceKey,
      uploadId,
    }),
  };
  return started;
});

/**
 * One part the client PUT, checked against the session's part size and
 * recorded in place of a retried one. The caller checks the session is
 * still uploading.
 */
export const recordSessionPart = (
  ctx: WriteContext,
  session: SessionDoc,
  args: { etag: string; partNumber: number; size: number }
) => {
  const totalParts = Math.ceil(session.fileSize / session.partSize);
  const expectedSize =
    args.partNumber === totalParts
      ? session.fileSize - session.partSize * (totalParts - 1)
      : session.partSize;
  if (
    !Number.isSafeInteger(args.partNumber) ||
    args.partNumber < 1 ||
    args.partNumber > totalParts ||
    args.size !== expectedSize ||
    !ETAG_PATTERN.test(args.etag)
  ) {
    throw refuse("INVALID_INPUT", "Uploaded part metadata is invalid");
  }
  const parts = session.parts
    .filter((part) => part.partNumber !== args.partNumber)
    .concat({ partNumber: args.partNumber, etag: args.etag, size: args.size })
    .sort((left, right) => left.partNumber - right.partNumber);
  ctx.docs.patch(fileUploadSessions, session._id, {
    parts,
    updatedAt: ctx.now,
  });
};

/** `recordMultipartPart`: one part the app PUT, checked against the session. */
const recordMultipartPart = (
  ctx: WriteContext,
  args: { etag: string; partNumber: number; sessionId: string; size: number }
) => {
  const session = readSession(ctx, args.sessionId);
  if (
    !session ||
    session.importJobId ||
    session.teakUserId !== ctx.teakUserId ||
    session.status !== "uploading" ||
    session.expiresAt <= ctx.now
  ) {
    throw refuse("NOT_FOUND", "Upload expired");
  }
  recordSessionPart(ctx, session, args);
  return null;
};

/** `completeMultipartUpload`: the Core Worker joins the recorded parts. */
const completeMultipartUpload = Effect.fn("uploads.completeMultipart")(
  function* (bg: BackgroundContext, sessionId: string) {
    const session = yield* bg.writing((ctx) => sessionForOwner(ctx, sessionId));
    if (!(session && ["uploading", "completed"].includes(session.status))) {
      return yield* Effect.fail(refuse("NOT_FOUND", "Upload not found"));
    }
    if (
      session.status === "completed" &&
      session.completedEtag &&
      session.completedSize === session.fileSize
    ) {
      return {
        uploadKey: session.sourceKey,
        etag: session.completedEtag,
        size: session.completedSize,
      };
    }
    const totalParts = Math.ceil(session.fileSize / session.partSize);
    if (session.parts.length !== totalParts) {
      return yield* Effect.fail(
        refuse("CONFLICT", "Upload has incomplete parts")
      );
    }
    const completed = yield* coreOp(bg.env, (core) =>
      core.completeMultipart({
        key: session.sourceKey,
        expectedSize: session.fileSize,
        parts: session.parts.map((part) => ({
          etag: part.etag,
          partNumber: part.partNumber,
        })),
        uploadId: session.uploadId,
      })
    );
    if (completed.kind !== "ok" || completed.data.size !== session.fileSize) {
      return yield* Effect.fail(new Error("multipart_complete_failed"));
    }
    // `markSessionCompleted`.
    yield* bg.writing((ctx) =>
      ctx.docs.patch(fileUploadSessions, sessionId, {
        completedEtag: completed.data.etag,
        completedSize: completed.data.size,
        status: "completed",
        updatedAt: ctx.now,
      })
    );
    return {
      uploadKey: completed.data.key,
      etag: completed.data.etag,
      size: completed.data.size,
    };
  }
);

export const MULTIPART_APP_WRITES: AppWrites = {
  "fileUploads:recordMultipartPart": appWrite(
    Schema.Struct({
      sessionId: DocumentId,
      partNumber: Schema.Finite,
      etag: Schema.String,
      size: Schema.Finite,
    }),
    recordMultipartPart
  ),
};

export const MULTIPART_ACCOUNT_WRITES: AccountWrites = {
  "fileUploads:prepareMultipartUpload": accountWrite(prepareArgs, (ctx, args) =>
    prepareMultipartUpload(ownerBackground(ctx), args)
  ),
  "fileUploads:completeMultipartUpload": accountWrite(
    Schema.Struct({ sessionId: DocumentId }),
    (ctx, { sessionId }) =>
      completeMultipartUpload(ownerBackground(ctx), sessionId)
  ),
};

/**
 * `expireUploadSessions` (the Core Worker's hourly cleanup, for one vault):
 * expired sessions are deleted, a still-uploading one's multipart upload
 * aborted first; an abort that fails is left to the bucket's lifecycle.
 * Answers how many it deleted.
 */
export const expiredUploadSessionsCleanup = Effect.fn(
  "uploads.cleanupExpiredSessions"
)(function* (bg: BackgroundContext) {
  let cleaned = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // `findExpiredSessions`.
    const sessions = yield* bg.writing((ctx) =>
      ctx.docs.decode<SessionDoc>(
        fileUploadSessions,
        ctx.docs
          .select(fileUploadSessions)
          .where(
            and(
              lt(fileUploadSessions.expiresAt, ctx.now),
              isNull(fileUploadSessions.importJobId)
            )
          )
          .orderBy(
            asc(fileUploadSessions.expiresAt),
            asc(fileUploadSessions.creationTime)
          )
          .limit(EXPIRED_PAGE)
          .values()
      )
    );
    for (const session of sessions) {
      if (session.status === "uploading") {
        yield* coreOp(bg.env, (core) =>
          core.abortMultipart({
            key: session.sourceKey,
            uploadId: session.uploadId,
          })
        ).pipe(Effect.ignore);
      }
      // `deleteSession`.
      yield* bg.writing((ctx) =>
        ctx.docs.delete(fileUploadSessions, session._id)
      );
      cleaned += 1;
    }
    if (sessions.length < EXPIRED_PAGE) {
      break;
    }
  }
  return cleaned;
});

/** `expiredUploadSessionsCleanup` as a Promise. */
export const cleanupExpiredUploadSessions = (
  bg: BackgroundContext
): Promise<number> => runRejectingAsThrown(expiredUploadSessionsCleanup(bg));
