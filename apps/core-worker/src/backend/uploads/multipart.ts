import type { Doc } from "@teak/api/appApi/model";
import type { PublicApiOperationId } from "@teak/api/contract";
import { PrepareMultipartUploadRequest } from "@teak/api/schemas/transfers";
import { MULTIPART_UPLOAD_THRESHOLD } from "@teak/shared/constants";
import {
  buildCardObjectKey,
  FILES_PENDING_CARD_SEGMENT,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect, Schema } from "effect";
import { randomUuid } from "../../services/crypto";
import { type AccountWrites, accountWrite } from "../account/context";
import type { BackgroundContext } from "../background/context";
import {
  type CoreEnv,
  coreOp,
  isCoreConfigured,
  multipartPartUrl,
} from "../background/core";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { DocumentId } from "../reads/appApi";
import { decodeInput } from "../reads/v1/appBacked";
import { v1Json } from "../reads/v1/envelope";
import { fileUploadSessions } from "../vault/schema";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { refuse, type WriteContext } from "../writes/context";
import { validateUploadRequest } from "./fileChecks";
import { finishPendingUpload } from "./finishUpload";
import { ensureCardQuotaAvailable, pendingUploadRegistered } from "./mint";
import { madeCardFields, ownerBackground, v1Background } from "./owner";
import {
  deleteExpiredPendingCards,
  findSavedUpload,
  rememberUploadCard,
  type UploadCardPlan,
  uploadCardPlan,
} from "./pendingCards";

// A large file's upload in parts (`fileUploads.ts`): the app asks for a
// session and a signed URL per part, records each part it PUT, and
// completes the upload, which the Core Worker joins into one object the
// app then finalizes into a card (`cards:finalizeUploadedCard`). A session
// lasts a day; the hourly sweep deletes expired ones
// (`expiredUploadSessionsCleanup`). An import's source uploads through a
// session too, one that names its job (`importJobId`); the import's own
// code (src/workflows/import/vault) starts, completes and expires it.

export type SessionDoc = Doc<"fileUploadSessions">;

export const MULTIPART_PART_SIZE = 8 * 1024 * 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const EXPIRED_PAGE = 50;
const MAX_PAGES = 100;

/** Opaque part ETags: R2's MD5s, or Miniflare's longer tokens. */
const ETAG_PATTERN = /^"?[A-Za-z0-9+/=_-]{1,512}"?$/u;

interface SessionResponse {
  /** The card an earlier try of the same save already made. */
  cardId?: string;
  partSize: number;
  partUrls: { partNumber: number; uploadUrl: string }[];
  sessionId: string;
  uploadedParts: number[];
  uploadKey: string;
}

const readSession = (ctx: Pick<WriteContext, "docs">, sessionId: string) =>
  ctx.docs.get<SessionDoc>(fileUploadSessions, sessionId);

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

const findActiveSession = Effect.fnUntraced(function* (
  ctx: WriteContext,
  file: { fileLastModified: number; fileName: string; fileSize: number }
): Effect.fn.Return<SessionDoc | null> {
  const [session] = yield* ctx.docs.all<SessionDoc>(
    fileUploadSessions,
    ctx.docs
      .sql`WHERE teak_user_id = ${ctx.teakUserId} AND file_name = ${file.fileName} AND file_size = ${file.fileSize} AND file_last_modified = ${file.fileLastModified} AND import_job_id IS NULL ORDER BY creation_time DESC LIMIT 1`
  );
  return session &&
    ["uploading", "completed"].includes(session.status) &&
    session.expiresAt > ctx.now
    ? session
    : null;
});

const sessionForOwner = Effect.fnUntraced(function* (
  ctx: WriteContext,
  sessionId: string
) {
  const session = yield* readSession(ctx, sessionId);
  return session?.teakUserId === ctx.teakUserId && !session.importJobId
    ? session
    : null;
});

const prepareArgs = Schema.Struct({
  fileName: Schema.String,
  fileSize: Schema.Finite,
  fileType: Schema.String,
  fileLastModified: Schema.Finite,
});

type PrepareArgs = typeof prepareArgs.Type;

const prepareMultipartUpload = Effect.fn("uploads.prepareMultipart")(function* (
  bg: BackgroundContext,
  args: PrepareArgs,
  card?: UploadCardPlan
) {
  yield* validateUploadRequest({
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
  const file = {
    fileName: args.fileName,
    fileSize: args.fileSize,
    mimeType: args.fileType,
  };
  const { existing, saved } = yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      const saved = yield* findSavedUpload(ctx, card?.saveId, file);
      if (saved?.cardId) {
        return { existing: null, saved };
      }
      const existing = yield* findActiveSession(ctx, args);
      if (existing && card) {
        yield* rememberUploadCard(ctx, existing.sourceKey, file, card);
      }
      return { existing, saved: null };
    })
  );
  if (saved) {
    const done: SessionResponse = {
      cardId: saved.cardId,
      sessionId: saved._id,
      uploadKey: saved.sourceKey,
      partSize: MULTIPART_PART_SIZE,
      uploadedParts: [],
      partUrls: [],
    };
    return done;
  }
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
    fileName: `${yield* randomUuid}-${args.fileName}`,
  });
  yield* pendingUploadRegistered(bg, sourceKey);
  const created = yield* coreOp(bg.env, (core) =>
    core.createMultipart({ key: sourceKey, contentType: args.fileType })
  );
  if (created.kind !== "ok") {
    return yield* Effect.fail(new Error("multipart_create_rejected"));
  }
  const { uploadId } = created.data;
  const sessionId = yield* bg
    .writing(
      Effect.fnUntraced(function* (ctx) {
        yield* ensureCardQuotaAvailable(ctx);
        if (card) {
          yield* rememberUploadCard(ctx, sourceKey, file, card);
        }
        return yield* ctx.docs.insert(fileUploadSessions, {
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
    )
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

export const recordSessionPart = Effect.fnUntraced(function* (
  ctx: WriteContext,
  session: SessionDoc,
  args: { etag: string; partNumber: number; size: number }
) {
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
    return yield* Effect.fail(
      refuse("INVALID_INPUT", "Uploaded part metadata is invalid")
    );
  }
  const parts = session.parts
    .filter((part) => part.partNumber !== args.partNumber)
    .concat({ partNumber: args.partNumber, etag: args.etag, size: args.size })
    .sort((left, right) => left.partNumber - right.partNumber);
  yield* ctx.docs.patch(fileUploadSessions, session._id, {
    parts,
    updatedAt: ctx.now,
  });
});

const recordMultipartPart = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: { etag: string; partNumber: number; sessionId: string; size: number }
) {
  const session = yield* readSession(ctx, args.sessionId);
  if (
    !session ||
    session.importJobId ||
    session.teakUserId !== ctx.teakUserId ||
    session.status !== "uploading" ||
    session.expiresAt <= ctx.now
  ) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Upload expired"));
  }
  yield* recordSessionPart(ctx, session, args);
  return null;
});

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
  "fileUploads:prepareMultipartUpload": accountWrite(
    prepareArgs,
    Effect.fnUntraced(function* (ctx, args) {
      return yield* prepareMultipartUpload(yield* ownerBackground(ctx), args);
    })
  ),
  "fileUploads:completeMultipartUpload": accountWrite(
    Schema.Struct({ sessionId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { sessionId }) {
      return yield* completeMultipartUpload(
        yield* ownerBackground(ctx),
        sessionId
      );
    })
  ),
};

/** The Teak app's own background; these calls take only a signed-in person. */
const signedInBackground = (call: V1WriteCall) =>
  call.read.session
    ? Effect.succeed(v1Background(call))
    : Effect.fail(refuse("UNAUTHENTICATED", "User must be authenticated"));

/** POST /v1/uploads/multipart: with `card`, Teak makes the card at the end. */
const prepareMultipartForV1: V1Write = Effect.fn("v1.prepareMultipartUpload")(
  function* (call) {
    const { card, ...file } = yield* decodeInput(
      PrepareMultipartUploadRequest,
      call.body
    );
    const bg = yield* signedInBackground(call);
    const plan =
      card &&
      (yield* uploadCardPlan(
        {
          fileName: file.fileName,
          fileSize: file.fileSize,
          mimeType: file.fileType,
        },
        card,
        call.cardSource
      ));
    const { cardId, ...session } = yield* prepareMultipartUpload(
      bg,
      file,
      plan
    );
    return v1Json(200, {
      ...session,
      ...madeCardFields(call.read.env, call.url, cardId),
    });
  }
);

/** POST /v1/uploads/multipart/{sessionId}/complete, and the file's card. */
const completeMultipartForV1: V1Write = Effect.fn("v1.completeMultipartUpload")(
  function* (call) {
    const { sessionId } = yield* decodeInput(
      Schema.Struct({ sessionId: DocumentId }),
      { sessionId: call.params.sessionId }
    );
    const bg = yield* signedInBackground(call);
    const completed = yield* completeMultipartUpload(bg, sessionId);
    const finished = yield* finishPendingUpload(bg, completed.uploadKey);
    return v1Json(200, {
      ...completed,
      ...madeCardFields(call.read.env, call.url, finished.cardId),
    });
  }
);

export const MULTIPART_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = {
  prepareMultipartUpload: prepareMultipartForV1,
  completeMultipartUpload: completeMultipartForV1,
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
  yield* deleteExpiredPendingCards(bg);
  let cleaned = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const sessions = yield* bg.writing((ctx) =>
      ctx.docs.all<SessionDoc>(
        fileUploadSessions,
        ctx.docs
          .sql`WHERE expires_at < ${ctx.now} AND import_job_id IS NULL ORDER BY expires_at, creation_time LIMIT ${EXPIRED_PAGE}`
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
