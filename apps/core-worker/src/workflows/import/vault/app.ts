import { FILES_IMPORT_MODES } from "@teak/shared/files/limits";
import {
  buildCardObjectKey,
  buildFileSigningPayload,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  IMPORT_SOURCES,
  type ImportMode,
  importContentType,
  importFileMatches,
  importMaxBytes,
} from "@teak/shared/importSources";
import { Effect, Schema } from "effect";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  owner,
} from "../../../backend/account/context";
import {
  type CoreEnv,
  checkKeyInNamespace,
  coreOp,
  multipartPartUrl,
} from "../../../backend/background/core";
import { bucketedSignatureExpiry } from "../../../backend/cards/fileUrls";
import { DocumentId } from "../../../backend/reads/appApi";
import type { SessionDoc } from "../../../backend/uploads/multipart";
import { type AppWrites, appWrite } from "../../../backend/writes/appWrite";
import { refuse } from "../../../backend/writes/context";
import { queueObjectDeletion } from "../../../backend/writes/outbox";
import { hmacSha256Hex } from "../../../services/crypto";
import { IMPORT_PART_BYTES } from "./constants";
import {
  claimCompletion,
  findUploadForUser,
  finishImportJob,
  holdsCompletionClaim,
  importSession,
  markCancelRequested,
  markQueued,
  readImportJob,
  recordImportPart,
  releaseCompletionClaim,
  reserveJob,
  uploadingImport,
} from "./jobs";

// An import's upload, as the apps run it (`importUpload.ts`, and
// `recordImportPart` in `dataImport.ts`): the source goes to R2 in 64 MiB
// parts the client PUTs to signed URLs, each recorded in the job's upload
// session (src/backend/uploads/multipart.ts) as it lands; the
// upload can be resumed, completed (which queues the import Workflow) or
// canceled, and a finished import's report downloaded.

const URL_TTL_SECONDS = 24 * 60 * 60;

interface UploadResult {
  jobId: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  uploadedParts: number[];
}

const validateSource = Effect.fnUntraced(function* (
  mode: ImportMode,
  fileName: string,
  fileSize: number
) {
  if (
    !fileName.trim() ||
    fileName.length > 255 ||
    !Number.isSafeInteger(fileSize) ||
    fileSize <= 0
  ) {
    return yield* Effect.fail(refuse("INVALID_FILE", "Import file is invalid"));
  }
  const source = IMPORT_SOURCES[mode];
  if (!importFileMatches(mode, fileName)) {
    return yield* Effect.fail(
      refuse(
        "INVALID_FILE",
        `Choose a ${source.extensions.join(" or ")} file from ${source.title}`
      )
    );
  }
  const maxBytes = importMaxBytes(mode, fileName);
  if (fileSize > maxBytes) {
    const limit =
      maxBytes >= 1024 ** 3
        ? `${maxBytes / 1024 ** 3} GiB`
        : `${maxBytes / 1024 ** 2} MiB`;
    return yield* Effect.fail(
      refuse("FILE_TOO_LARGE", `${source.title} files are limited to ${limit}`)
    );
  }
});

const totalParts = (fileSize: number) =>
  Math.ceil(fileSize / IMPORT_PART_BYTES);

const signMissingParts = (
  env: CoreEnv,
  args: { fileSize: number; key: string; uploaded: number[]; uploadId: string }
) => {
  const uploaded = new Set(args.uploaded);
  const missing: number[] = [];
  for (
    let partNumber = 1;
    partNumber <= totalParts(args.fileSize);
    partNumber += 1
  ) {
    if (!uploaded.has(partNumber)) {
      missing.push(partNumber);
    }
  }
  return Effect.forEach(missing, (partNumber) =>
    multipartPartUrl(env, {
      key: args.key,
      uploadId: args.uploadId,
      partNumber,
      size: Math.min(
        IMPORT_PART_BYTES,
        args.fileSize - (partNumber - 1) * IMPORT_PART_BYTES
      ),
      ttlSeconds: URL_TTL_SECONDS,
    }).pipe(Effect.map((url) => ({ partNumber, url })))
  );
};

const readJob = (ctx: AccountContext, jobId: string) =>
  ctx.writing((write) => readImportJob(write, jobId));

/**
 * `createImportUpload`: R2 starts the multipart upload, then the job and
 * its session are made together; a job refused there aborts the upload.
 */
const createImportUpload = Effect.fn("import.createUpload")(function* (
  ctx: AccountContext,
  args: {
    fileLastModified: number;
    fileName: string;
    fileSize: number;
    mode: ImportMode;
  }
) {
  const { teakUserId: userId } = yield* owner(ctx);
  yield* validateSource(args.mode, args.fileName, args.fileSize);
  const sourceKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    userId,
    role: "import-source",
    fileName: args.fileName,
  });
  const fileType = importContentType(args.fileName);
  const creation = yield* coreOp(ctx.env, (core) =>
    core.createMultipart({ key: sourceKey, contentType: fileType })
  );
  if (creation.kind !== "ok" || !creation.data.uploadId) {
    return yield* Effect.fail(new Error("R2 did not return an upload ID"));
  }
  const { uploadId } = creation.data;
  const jobId = yield* ctx
    .writing((write) =>
      reserveJob(write, { ...args, fileType, sourceKey, uploadId })
    )
    .pipe(
      Effect.onError(() =>
        coreOp(ctx.env, (core) =>
          core.abortMultipart({ key: sourceKey, uploadId })
        ).pipe(Effect.ignore)
      )
    );
  const parts = yield* signMissingParts(ctx.env, {
    key: sourceKey,
    uploadId,
    fileSize: args.fileSize,
    uploaded: [],
  });
  return {
    jobId,
    partSize: IMPORT_PART_BYTES,
    uploadedParts: [],
    parts,
  } satisfies UploadResult;
});

const resumeImportUpload = Effect.fn("import.resumeUpload")(function* (
  ctx: AccountContext,
  args: { fileLastModified: number; fileName: string; fileSize: number }
) {
  yield* owner(ctx);
  const upload = yield* ctx.writing(
    Effect.fnUntraced(function* (write) {
      const job = yield* findUploadForUser(write);
      const session = job && (yield* importSession(write, job._id));
      return job && session ? { job, session } : null;
    })
  );
  if (!upload) {
    return yield* Effect.fail(
      refuse("NO_UPLOAD", "No resumable import was found")
    );
  }
  const { job, session } = upload;
  if (
    job.fileName !== args.fileName ||
    job.fileSize !== args.fileSize ||
    job.fileLastModified !== args.fileLastModified
  ) {
    return yield* Effect.fail(
      refuse("FILE_MISMATCH", "Select the same file to resume this import")
    );
  }
  if (session.expiresAt <= ctx.now) {
    return yield* Effect.fail(
      refuse("UPLOAD_EXPIRED", "This upload has expired")
    );
  }
  const uploadedParts = session.parts.map((part) => part.partNumber);
  const parts = yield* signMissingParts(ctx.env, {
    key: session.sourceKey,
    uploadId: session.uploadId,
    fileSize: session.fileSize,
    uploaded: uploadedParts,
  });
  return {
    jobId: job._id,
    partSize: IMPORT_PART_BYTES,
    uploadedParts,
    parts,
  } satisfies UploadResult;
});

/** The recorded parts, checked against the file before R2 joins them. */
const completeParts = Effect.fnUntraced(function* (session: SessionDoc) {
  const { parts } = session;
  const expected = totalParts(session.fileSize);
  if (
    parts.length !== expected ||
    parts.some((part, index) => part.partNumber !== index + 1)
  ) {
    return yield* Effect.fail(
      refuse("INCOMPLETE_UPLOAD", "Not all upload parts are present")
    );
  }
  const recordedSize = parts.reduce((sum, part) => sum + part.size, 0);
  if (
    recordedSize !== session.fileSize ||
    parts.slice(0, -1).some((part) => part.size !== IMPORT_PART_BYTES)
  ) {
    return yield* Effect.fail(
      refuse(
        "INVALID_UPLOAD",
        "Uploaded part sizes do not match the selected file"
      )
    );
  }
  return parts;
});

/**
 * `completeImportUpload`: R2 joins the parts, and the job is queued for
 * its Workflow, under a claim so a second call can't do either twice.
 */
const completeImportUpload = Effect.fn("import.completeUpload")(function* (
  ctx: AccountContext,
  { jobId }: { jobId: string }
) {
  yield* owner(ctx);
  const upload = yield* ctx.writing((write) => uploadingImport(write, jobId));
  if (!upload) {
    return yield* Effect.fail(new Error("Import upload not found"));
  }
  const { job, session } = upload;
  const parts = yield* completeParts(session);
  const { uploadId } = session;
  const claim = yield* ctx.writing((write) =>
    claimCompletion(write, { jobId, uploadId })
  );
  yield* Effect.gen(function* () {
    const completion = yield* coreOp(ctx.env, (core) =>
      core.completeMultipart({
        key: job.sourceKey,
        uploadId,
        expectedSize: job.fileSize,
        parts: parts.map(({ partNumber, etag }) => ({ partNumber, etag })),
      })
    );
    if (completion.kind !== "ok" || completion.data.size !== job.fileSize) {
      yield* ctx.writing(
        Effect.fnUntraced(function* (write) {
          if (yield* holdsCompletionClaim(write, jobId, claim)) {
            yield* queueObjectDeletion(write, [job.sourceKey]);
          }
        })
      );
      return yield* Effect.fail(
        refuse("INVALID_UPLOAD", "Completed upload size is invalid")
      );
    }
    yield* ctx.writing((write) => markQueued(write, jobId, claim));
  }).pipe(
    Effect.ensuring(
      ctx
        .writing((write) => releaseCompletionClaim(write, jobId, claim))
        .pipe(Effect.orDie)
    )
  );
  return null;
});

const cancelImport = Effect.fn("import.cancel")(function* (
  ctx: AccountContext,
  { jobId }: { jobId: string }
) {
  yield* owner(ctx);
  const state = yield* ctx.writing((write) =>
    markCancelRequested(write, jobId)
  );
  if (!state.active) {
    return { canceled: false };
  }
  const { sourceKey, uploadId } = state;
  if (uploadId) {
    const result = yield* coreOp(ctx.env, (core) =>
      core.abortMultipart({ key: sourceKey, uploadId })
    );
    if (result.kind !== "ok") {
      return yield* Effect.fail(new Error("import_abort_unconfirmed"));
    }
    yield* ctx.writing((write) =>
      finishImportJob(write, { jobId, status: "canceled" })
    );
  }
  return { canceled: true };
});

const signReportUrl = Effect.fnUntraced(function* (
  ctx: AccountContext,
  key: string
) {
  const secret = ctx.env.FILES_SIGNING_SECRET;
  if (!secret) {
    return yield* Effect.die(new Error("files_worker_not_configured"));
  }
  yield* Effect.orDie(Effect.fromResult(checkKeyInNamespace(ctx.env, key)));
  const base = ctx.env.FILES_BASE;
  if (!base) {
    return yield* Effect.die(new Error("files_worker_not_configured"));
  }
  const response = {
    contentDisposition: 'attachment; filename="teak-import-report.txt"',
    contentType: "text/plain; charset=utf-8",
  } as const;
  const exp = String(bucketedSignatureExpiry(Math.floor(ctx.now / 1000)));
  const sig = yield* hmacSha256Hex(
    secret,
    buildFileSigningPayload({ key, exp, ...response })
  );
  const params = new URLSearchParams({ exp, sig });
  params.set("ct", response.contentType);
  params.set("cd", response.contentDisposition);
  return `${base.replace(/\/+$/, "")}/${key}?${params.toString()}`;
});

const getImportReportUrl = Effect.fn("import.reportUrl")(function* (
  ctx: AccountContext,
  { jobId }: { jobId: string }
) {
  yield* owner(ctx);
  const job = yield* readJob(ctx, jobId);
  if (!job?.reportKey) {
    return yield* Effect.fail(new Error("Import report is unavailable"));
  }
  return yield* signReportUrl(ctx, job.reportKey);
});

const jobArgs = Schema.Struct({ jobId: DocumentId });

export const IMPORT_ACCOUNT_WRITES: AccountWrites = {
  "importUpload:createImportUpload": accountWrite(
    Schema.Struct({
      mode: Schema.Literals(FILES_IMPORT_MODES),
      fileName: Schema.String,
      fileSize: Schema.Finite,
      fileLastModified: Schema.Finite,
    }),
    createImportUpload
  ),
  "importUpload:resumeImportUpload": accountWrite(
    Schema.Struct({
      fileName: Schema.String,
      fileSize: Schema.Finite,
      fileLastModified: Schema.Finite,
    }),
    resumeImportUpload
  ),
  "importUpload:completeImportUpload": accountWrite(
    jobArgs,
    completeImportUpload
  ),
  "importUpload:cancelImport": accountWrite(jobArgs, cancelImport),
  "importUpload:getImportReportUrl": accountWrite(jobArgs, getImportReportUrl),
};

export const IMPORT_APP_WRITES: AppWrites = {
  "dataImport:recordImportPart": appWrite(
    Schema.Struct({
      jobId: DocumentId,
      partNumber: Schema.Finite,
      etag: Schema.String,
      size: Schema.Finite,
    }),
    recordImportPart
  ),
};
