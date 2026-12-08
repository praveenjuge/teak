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
import { z } from "zod";
import { hmacSha256Hex } from "../../../protocol";
import { documentId } from "../../reads/appApi";
import { bucketedSignatureExpiry } from "../../reads/cards/fileUrls";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  requireOwner,
} from "../../writes/account/context";
import { type AppWrites, appWrite } from "../../writes/appWrite";
import { refuse } from "../../writes/context";
import { queueObjectDeletion } from "../../writes/outbox";
import {
  assertKeyInNamespace,
  type CoreEnv,
  callCoreOp,
  signedMultipartPartUrl,
} from "../core";
import { IMPORT_PART_BYTES, IMPORT_UPLOAD_TTL_MS } from "./constants";
import {
  attachMultipart,
  claimCompletion,
  findUploadForUser,
  finishImportJob,
  holdsCompletionClaim,
  type ImportJobDoc,
  markCancelRequested,
  markQueued,
  readImportJob,
  recordImportPart,
  releaseCompletionClaim,
  reserveJob,
} from "./jobs";

// An import's upload, as the apps run it (`importUpload.ts`, and
// `recordImportPart` in `dataImport.ts`): the source goes to R2 in 64 MiB
// parts the client PUTs to signed URLs, each recorded as it lands; the
// upload can be resumed, completed (which queues the import Workflow) or
// canceled, and a finished import's report downloaded.

/** How long a part's upload URL lasts. */
const URL_TTL_SECONDS = 24 * 60 * 60;

interface RecordedPart {
  etag: string;
  partNumber: number;
  size: number;
}

interface UploadResult {
  jobId: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  uploadedParts: number[];
}

/** `validateSource`: a file of the source's kind, under its limit. */
const validateSource = (
  mode: ImportMode,
  fileName: string,
  fileSize: number
) => {
  if (
    !fileName.trim() ||
    fileName.length > 255 ||
    !Number.isSafeInteger(fileSize) ||
    fileSize <= 0
  ) {
    throw refuse("INVALID_FILE", "Import file is invalid");
  }
  const source = IMPORT_SOURCES[mode];
  if (!importFileMatches(mode, fileName)) {
    throw refuse(
      "INVALID_FILE",
      `Choose a ${source.extensions.join(" or ")} file from ${source.title}`
    );
  }
  const maxBytes = importMaxBytes(mode, fileName);
  if (fileSize > maxBytes) {
    const limit =
      maxBytes >= 1024 ** 3
        ? `${maxBytes / 1024 ** 3} GiB`
        : `${maxBytes / 1024 ** 2} MiB`;
    throw refuse(
      "FILE_TOO_LARGE",
      `${source.title} files are limited to ${limit}`
    );
  }
};

const totalParts = (fileSize: number) =>
  Math.ceil(fileSize / IMPORT_PART_BYTES);

const recordedParts = (job: { uploadedParts?: RecordedPart[] }) =>
  [...(job.uploadedParts ?? [])].sort(
    (left, right) => left.partNumber - right.partNumber
  );

/** `signMissingParts`: an upload URL for each part not yet recorded. */
const signMissingParts = async (
  env: CoreEnv,
  args: { fileSize: number; key: string; uploaded: number[]; uploadId: string }
) => {
  const uploaded = new Set(args.uploaded);
  const parts: { partNumber: number; url: string }[] = [];
  for (
    let partNumber = 1;
    partNumber <= totalParts(args.fileSize);
    partNumber += 1
  ) {
    if (uploaded.has(partNumber)) {
      continue;
    }
    const url = await signedMultipartPartUrl(env, {
      key: args.key,
      uploadId: args.uploadId,
      partNumber,
      size: Math.min(
        IMPORT_PART_BYTES,
        args.fileSize - (partNumber - 1) * IMPORT_PART_BYTES
      ),
      ttlSeconds: URL_TTL_SECONDS,
    });
    parts.push({ partNumber, url });
  }
  return parts;
};

const readJob = (ctx: AccountContext, jobId: string) =>
  ctx.vault((write) => readImportJob(write, jobId));

/** `createImportUpload`. */
const createImportUpload = async (
  ctx: AccountContext,
  args: {
    fileLastModified: number;
    fileName: string;
    fileSize: number;
    mode: ImportMode;
  }
): Promise<UploadResult> => {
  const { teakUserId: userId } = requireOwner(ctx);
  validateSource(args.mode, args.fileName, args.fileSize);
  const sourceKey = buildCardObjectKey({
    envPrefix: parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    userId,
    role: "import-source",
    fileName: args.fileName,
  });
  const jobId = await ctx.vault((write) =>
    reserveJob(write, {
      ...args,
      userId,
      sourceKey,
      uploadExpiresAt: ctx.now + IMPORT_UPLOAD_TTL_MS,
    })
  );
  let uploadId: string;
  try {
    const creation = await callCoreOp(ctx.env, (core) =>
      core.createMultipart({
        key: sourceKey,
        contentType: importContentType(args.fileName),
      })
    );
    if (creation.kind !== "ok" || !creation.data.uploadId) {
      throw new Error("R2 did not return an upload ID");
    }
    uploadId = creation.data.uploadId;
    const attached = await ctx.vault((write) =>
      attachMultipart(write, jobId, uploadId)
    );
    if (attached) {
      const parts = await signMissingParts(ctx.env, {
        key: sourceKey,
        uploadId,
        fileSize: args.fileSize,
        uploaded: [],
      });
      return { jobId, partSize: IMPORT_PART_BYTES, uploadedParts: [], parts };
    }
  } catch (error) {
    await ctx.vault((write) =>
      finishImportJob(write, {
        jobId,
        status: "failed",
        failureClass: "upload_setup_failed",
      })
    );
    throw error;
  }
  // Canceled while R2 created the upload; `attachMultipart` ended the job.
  await callCoreOp(ctx.env, (core) =>
    core.abortMultipart({ key: sourceKey, uploadId })
  );
  throw refuse("IMPORT_CANCELED", "The import was canceled");
};

/** `resumeImportUpload`: the parts still missing from the same file. */
const resumeImportUpload = async (
  ctx: AccountContext,
  args: { fileLastModified: number; fileName: string; fileSize: number }
): Promise<UploadResult> => {
  requireOwner(ctx);
  const job = await ctx.vault(findUploadForUser);
  if (!job?.uploadId) {
    throw refuse("NO_UPLOAD", "No resumable import was found");
  }
  if (
    job.fileName !== args.fileName ||
    job.fileSize !== args.fileSize ||
    job.fileLastModified !== args.fileLastModified
  ) {
    throw refuse("FILE_MISMATCH", "Select the same file to resume this import");
  }
  if ((job.uploadExpiresAt ?? 0) <= ctx.now) {
    throw refuse("UPLOAD_EXPIRED", "This upload has expired");
  }
  const uploadedParts = recordedParts(job).map((part) => part.partNumber);
  const parts = await signMissingParts(ctx.env, {
    key: job.sourceKey,
    uploadId: job.uploadId,
    fileSize: job.fileSize,
    uploaded: uploadedParts,
  });
  return {
    jobId: job._id,
    partSize: IMPORT_PART_BYTES,
    uploadedParts,
    parts,
  };
};

/** The recorded parts, checked against the file before R2 joins them. */
const completeParts = (job: ImportJobDoc) => {
  const parts = recordedParts(job);
  const expected = totalParts(job.fileSize);
  if (
    parts.length !== expected ||
    parts.some((part, index) => part.partNumber !== index + 1)
  ) {
    throw refuse("INCOMPLETE_UPLOAD", "Not all upload parts are present");
  }
  const recordedSize = parts.reduce((sum, part) => sum + part.size, 0);
  if (
    recordedSize !== job.fileSize ||
    parts.slice(0, -1).some((part) => part.size !== IMPORT_PART_BYTES)
  ) {
    throw refuse(
      "INVALID_UPLOAD",
      "Uploaded part sizes do not match the selected file"
    );
  }
  return parts;
};

/**
 * `completeImportUpload`: R2 joins the parts, and the job is queued for
 * its Workflow, under a claim so a second call can't do either twice.
 */
const completeImportUpload = async (
  ctx: AccountContext,
  { jobId }: { jobId: string }
): Promise<null> => {
  const { teakUserId: userId } = requireOwner(ctx);
  const job = await readJob(ctx, jobId);
  if (
    !job ||
    job.userId !== userId ||
    job.status !== "uploading" ||
    !job.uploadId
  ) {
    throw new Error("Import upload not found");
  }
  const parts = completeParts(job);
  const uploadId = job.uploadId;
  const claim = await ctx.vault((write) =>
    claimCompletion(write, { jobId, uploadId })
  );
  try {
    const completion = await callCoreOp(ctx.env, (core) =>
      core.completeMultipart({
        key: job.sourceKey,
        uploadId,
        expectedSize: job.fileSize,
        parts: parts.map(({ partNumber, etag }) => ({ partNumber, etag })),
      })
    );
    if (completion.kind !== "ok" || completion.data.size !== job.fileSize) {
      await ctx.vault((write) => {
        if (holdsCompletionClaim(write, jobId, claim)) {
          queueObjectDeletion(write, [job.sourceKey]);
        }
      });
      throw refuse("INVALID_UPLOAD", "Completed upload size is invalid");
    }
    await ctx.vault((write) => markQueued(write, jobId, claim));
  } finally {
    await ctx.vault((write) => releaseCompletionClaim(write, jobId, claim));
  }
  return null;
};

/** `cancelImport`: stops an active import, aborting an upload in flight. */
const cancelImport = async (
  ctx: AccountContext,
  { jobId }: { jobId: string }
): Promise<{ canceled: boolean }> => {
  requireOwner(ctx);
  const state = await ctx.vault((write) => markCancelRequested(write, jobId));
  if (!state.active) {
    return { canceled: false };
  }
  const { sourceKey, uploadId } = state;
  if (uploadId) {
    const result = await callCoreOp(ctx.env, (core) =>
      core.abortMultipart({ key: sourceKey, uploadId })
    );
    if (result.kind !== "ok") {
      throw new Error("import_abort_unconfirmed");
    }
    await ctx.vault((write) =>
      finishImportJob(write, { jobId, status: "canceled" })
    );
  }
  return { canceled: true };
};

/** `getR2Url` with the report's download headers. */
const signReportUrl = async (ctx: AccountContext, key: string) => {
  const secret = ctx.env.FILES_SIGNING_SECRET;
  if (!secret) {
    throw new Error("files_worker_not_configured");
  }
  assertKeyInNamespace(ctx.env, key);
  const base = ctx.env.FILES_BASE;
  if (!base) {
    throw new Error("files_worker_not_configured");
  }
  const response = {
    contentDisposition: 'attachment; filename="teak-import-report.txt"',
    contentType: "text/plain; charset=utf-8",
  } as const;
  const exp = String(bucketedSignatureExpiry(Math.floor(ctx.now / 1000)));
  const sig = await hmacSha256Hex(
    secret,
    buildFileSigningPayload({ key, exp, ...response })
  );
  const params = new URLSearchParams({ exp, sig });
  params.set("ct", response.contentType);
  params.set("cd", response.contentDisposition);
  return `${base.replace(/\/+$/, "")}/${key}?${params.toString()}`;
};

/** `getImportReportUrl`: a link to download the failed items' report. */
const getImportReportUrl = async (
  ctx: AccountContext,
  { jobId }: { jobId: string }
): Promise<string> => {
  const { teakUserId: userId } = requireOwner(ctx);
  const job = await readJob(ctx, jobId);
  if (!job || job.userId !== userId || !job.reportKey) {
    throw new Error("Import report is unavailable");
  }
  return await signReportUrl(ctx, job.reportKey);
};

const jobArgs = z.strictObject({ jobId: documentId() });

/** The import actions, which await R2 through the Core Worker. */
export const IMPORT_ACCOUNT_WRITES: AccountWrites = {
  "importUpload:createImportUpload": accountWrite(
    z.strictObject({
      mode: z.enum(FILES_IMPORT_MODES),
      fileName: z.string(),
      fileSize: z.number(),
      fileLastModified: z.number(),
    }),
    createImportUpload
  ),
  "importUpload:resumeImportUpload": accountWrite(
    z.strictObject({
      fileName: z.string(),
      fileSize: z.number(),
      fileLastModified: z.number(),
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

/** `dataImport:recordImportPart`, a write in the vault. */
export const IMPORT_APP_WRITES: AppWrites = {
  "dataImport:recordImportPart": appWrite(
    z.strictObject({
      jobId: documentId(),
      partNumber: z.number(),
      etag: z.string(),
      size: z.number(),
    }),
    recordImportPart
  ),
};
