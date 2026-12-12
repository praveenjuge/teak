import {
  FILES_PENDING_UPLOAD_STALE_AFTER_MS,
  FILES_USER_KEY_ROOTS,
  isPendingUploadKey,
  isSameUserNamespace,
  isValidObjectKey,
} from "@teak/shared/files/storage";
import { Data, Effect } from "effect";
import { tryCall } from "../boundary/call";
import { freezeObject } from "../deletionGate";
import { InvalidOpInput, OpFailure, runOpEffect } from "../opFailure";
import {
  objectKeyParam,
  optionalString,
  type RawOpParams,
  requiredString,
} from "../opParams";
import type { FilesOpsEnv } from "../ops";
import {
  FILES_MULTIPART_MAX_PARTS,
  FILES_PROCESSOR_VERSION,
  type FilesCleanupPendingUploadsResult,
  type FilesFinalizeUploadResult,
  type FilesStoredObject,
  MAX_DISPATCH_DELETE_KEYS,
} from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services";
import { isMissingMultipartUpload } from "./missingMultipartUpload";

const CLEANUP_LIST_PAGE_SIZE = 1000;
const CLEANUP_MAX_PAGES = 10;
const CLEANUP_DELETE_BATCH_SIZE = 100;

/** Two keys in the same user's folder. */
const sameUserKeys = (params: RawOpParams) => {
  const sourceKey = objectKeyParam(params, "sourceKey");
  const destinationKey = objectKeyParam(params, "destinationKey");
  if (!isSameUserNamespace(sourceKey, destinationKey)) {
    throw new InvalidOpInput("invalid_storage_key");
  }
  return { destinationKey, sourceKey };
};

const keyList = (value: unknown): string[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_DISPATCH_DELETE_KEYS ||
    value.some((key) => typeof key !== "string" || !isValidObjectKey(key))
  ) {
    throw new InvalidOpInput("invalid_keys");
  }
  return Array.from(new Set(value as string[]));
};

/** An R2 write, list or delete that failed; reads go through FilesBucket. */
export class R2WriteFailed extends Data.TaggedError("R2WriteFailed")<{
  readonly cause: unknown;
  readonly key: string;
}> {}

const r2 = <A>(
  key: string,
  run: () => Promise<A>
): Effect.Effect<A, R2WriteFailed> =>
  tryCall({
    try: run,
    catch: (cause) => new R2WriteFailed({ cause, key }),
  });

const reads = (env: FilesOpsEnv) => FilesBucket.layer(env.BUCKET);

export const multipartCreated = (
  env: FilesOpsEnv,
  key: string,
  contentType: string
): Effect.Effect<{ key: string; uploadId: string }, R2WriteFailed> =>
  r2(key, () =>
    env.BUCKET.createMultipartUpload(key, { httpMetadata: { contentType } })
  ).pipe(
    Effect.map((upload) => ({ key: upload.key, uploadId: upload.uploadId }))
  );

export const createMultipart = (env: FilesOpsEnv, params: RawOpParams) =>
  multipartCreated(
    env,
    objectKeyParam(params),
    optionalString(params, "contentType") ?? "application/octet-stream"
  );

interface CompleteMultipartRequest {
  expectedSize: number;
  key: string;
  parts: R2UploadedPart[];
  uploadId: string;
}

const completeMultipartRequest = (
  params: RawOpParams
): CompleteMultipartRequest => {
  const { parts, expectedSize } = params;
  if (
    !Array.isArray(parts) ||
    parts.length === 0 ||
    parts.length > FILES_MULTIPART_MAX_PARTS ||
    typeof expectedSize !== "number" ||
    !Number.isSafeInteger(expectedSize) ||
    expectedSize < 0
  ) {
    throw new InvalidOpInput("invalid_parts");
  }
  const key = objectKeyParam(params);
  const uploadId = requiredString(params, "uploadId");
  return {
    expectedSize,
    key,
    parts: parts.map((part) => {
      const value = part as Record<string, unknown>;
      if (
        typeof value.partNumber !== "number" ||
        typeof value.etag !== "string"
      ) {
        throw new InvalidOpInput("invalid_part");
      }
      return { partNumber: value.partNumber, etag: value.etag };
    }),
    uploadId,
  };
};

/** Completes an upload, or answers the object a past completion stored. */
export const multipartCompleted = (
  env: FilesOpsEnv,
  request: CompleteMultipartRequest
): Effect.Effect<FilesStoredObject, OpFailure | R2ReadFailed | R2WriteFailed> =>
  Effect.gen(function* () {
    const { expectedSize, key } = request;
    const existing = yield* FilesBucket.use((files) => files.head(key)).pipe(
      Effect.provide(reads(env))
    );
    if (existing) {
      if (existing.size !== expectedSize) {
        return yield* new OpFailure("source_changed");
      }
      return {
        etag: existing.httpEtag,
        key: existing.key,
        size: existing.size,
      };
    }
    const object = yield* r2(key, () =>
      env.BUCKET.resumeMultipartUpload(key, request.uploadId).complete(
        request.parts
      )
    );
    return { etag: object.httpEtag, key: object.key, size: object.size };
  });

export const completeMultipart = (env: FilesOpsEnv, params: RawOpParams) =>
  multipartCompleted(env, completeMultipartRequest(params));

/** Aborts an upload; one R2 no longer knows counts as aborted. */
export const multipartAborted = (
  env: FilesOpsEnv,
  key: string,
  uploadId: string
): Effect.Effect<{ aborted: true }, R2WriteFailed> =>
  r2(key, () => env.BUCKET.resumeMultipartUpload(key, uploadId).abort()).pipe(
    Effect.catchIf(
      (error) => isMissingMultipartUpload(error.cause),
      () => Effect.void
    ),
    Effect.as({ aborted: true as const })
  );

export const abortMultipartOp = (env: FilesOpsEnv, params: RawOpParams) =>
  multipartAborted(
    env,
    objectKeyParam(params),
    requiredString(params, "uploadId")
  );

export const abortMultipart = (
  env: FilesOpsEnv,
  params: RawOpParams
): Promise<{ aborted: true }> =>
  runOpEffect(Effect.suspend(() => abortMultipartOp(env, params)));

export const freezeObjectOp = (env: FilesOpsEnv, params: RawOpParams) => {
  const key = objectKeyParam(params);
  return r2(key, () => freezeObject(env, key)).pipe(
    Effect.map((frozen) => ({ frozen }))
  );
};

interface FinalizeUploadRequest {
  destinationKey: string;
  expectedEtag: string | null;
  expectedSize: unknown;
  readText: boolean;
  sourceKey: string;
}

/** Copies an upload from its pending key to its card's stored key. */
export const uploadFinalized = (
  env: FilesOpsEnv,
  request: FinalizeUploadRequest
): Effect.Effect<
  FilesFinalizeUploadResult,
  OpFailure | R2ReadFailed | R2WriteFailed
> =>
  Effect.gen(function* () {
    const { destinationKey, expectedEtag, expectedSize, sourceKey } = request;
    // Transient R2 errors are retried; any other is thrown as R2 threw it.
    const source = yield* FilesBucket.use((files) => files.get(sourceKey)).pipe(
      Effect.provide(reads(env))
    );
    if (!source) {
      return yield* new OpFailure("source_not_found");
    }
    if (
      (expectedEtag && source.httpEtag !== expectedEtag) ||
      (typeof expectedSize === "number" && source.size !== expectedSize)
    ) {
      yield* r2(sourceKey, () => source.body.cancel());
      return yield* new OpFailure("source_changed");
    }
    let content: string | undefined;
    let body: ReadableStream | Uint8Array = source.body;
    if (request.readText) {
      const bytes = new Uint8Array(
        yield* Effect.tryPromise({
          try: () => source.arrayBuffer(),
          catch: (cause) => new R2ReadFailed({ cause, key: sourceKey }),
        })
      );
      body = bytes;
      content = yield* Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            bytes
          ),
        catch: () => new InvalidOpInput("invalid_utf8"),
      });
    }
    const stored = yield* r2(destinationKey, () =>
      env.BUCKET.put(destinationKey, body, {
        httpMetadata: source.httpMetadata,
        customMetadata: {
          ...source.customMetadata,
          processorVersion: FILES_PROCESSOR_VERSION,
          sourceEtag: source.httpEtag,
        },
      })
    );
    return {
      content,
      destinationKey,
      sourceEtag: source.httpEtag,
      storedEtag: stored.httpEtag,
      storedFileSize: source.size,
      storedMimeType: source.httpMetadata?.contentType,
    };
  });

export const finalizeUploadOp = (env: FilesOpsEnv, params: RawOpParams) =>
  uploadFinalized(env, {
    ...sameUserKeys(params),
    expectedEtag: optionalString(params, "expectedEtag"),
    expectedSize: params.expectedSize,
    readText: params.readText === true,
  });

export const finalizeUpload = (
  env: FilesOpsEnv,
  params: RawOpParams
): Promise<FilesFinalizeUploadResult> =>
  runOpEffect(Effect.suspend(() => finalizeUploadOp(env, params)));

export const finalizeImageKeys = sameUserKeys;

/** Deletes stale pending uploads under `prefix`, a few pages at a time. */
export const stalePendingUploadsCleaned = (
  env: FilesOpsEnv,
  prefix: string,
  startCursor: string | null,
  now: number
): Effect.Effect<FilesCleanupPendingUploadsResult, R2WriteFailed> =>
  Effect.gen(function* () {
    let cursor = startCursor;
    let deleted = 0;
    let pages = 0;
    const staleBefore = now - FILES_PENDING_UPLOAD_STALE_AFTER_MS;
    do {
      const listed = yield* r2(prefix, () =>
        env.BUCKET.list({
          prefix,
          ...(cursor ? { cursor } : {}),
          limit: CLEANUP_LIST_PAGE_SIZE,
        })
      );
      const staleKeys = listed.objects.flatMap((object) =>
        isPendingUploadKey(object.key) &&
        object.uploaded.getTime() <= staleBefore
          ? [object.key]
          : []
      );
      for (
        let index = 0;
        index < staleKeys.length;
        index += CLEANUP_DELETE_BATCH_SIZE
      ) {
        const batch = staleKeys.slice(index, index + CLEANUP_DELETE_BATCH_SIZE);
        yield* r2(prefix, () => env.BUCKET.delete(batch));
      }
      deleted += staleKeys.length;
      pages += 1;
      cursor = listed.truncated ? (listed.cursor ?? null) : null;
    } while (cursor && pages < CLEANUP_MAX_PAGES);
    return { cursor, deleted, pages };
  });

export const cleanupStalePendingUploads = (
  env: FilesOpsEnv,
  params: RawOpParams
) =>
  Effect.gen(function* () {
    const prefix = requiredString(params, "prefix");
    if (!(FILES_USER_KEY_ROOTS as readonly string[]).includes(prefix)) {
      return yield* new InvalidOpInput("invalid_cleanup_params");
    }
    return yield* stalePendingUploadsCleaned(
      env,
      prefix,
      optionalString(params, "cursor"),
      Date.now()
    );
  });

export const deleteObject = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const key = objectKeyParam(params);
    return yield* r2(key, () => env.BUCKET.delete(key)).pipe(
      Effect.as({ deleted: true as const })
    );
  });

export const deleteObjects = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const keys = keyList(params.keys);
    // R2 treats missing objects as success for batch deletes.
    return yield* r2(keys[0] ?? "", () => env.BUCKET.delete(keys)).pipe(
      Effect.as({ deleted: keys.length })
    );
  });

export const headObject = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const key = objectKeyParam(params);
    const object = yield* FilesBucket.use((files) => files.head(key)).pipe(
      Effect.provide(reads(env))
    );
    if (!object) {
      return { exists: false as const };
    }
    return {
      contentType: object.httpMetadata?.contentType,
      etag: object.httpEtag,
      exists: true as const,
      size: object.size,
    };
  });

export const listObjects = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const prefix = requiredString(params, "prefix");
    if (
      !FILES_USER_KEY_ROOTS.some((root) => prefix.startsWith(root)) ||
      prefix.includes("\0")
    ) {
      return yield* new InvalidOpInput("invalid_prefix");
    }
    const limit = params.limit;
    if (
      limit !== undefined &&
      (typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit <= 0 ||
        limit > 1000)
    ) {
      return yield* new InvalidOpInput("invalid_limit");
    }
    const cursor = optionalString(params, "cursor");
    const listed = yield* r2(prefix, () =>
      env.BUCKET.list({
        prefix,
        ...(cursor ? { cursor } : {}),
        ...(limit ? { limit } : {}),
      })
    );
    return {
      cursor: listed.truncated ? (listed.cursor ?? null) : null,
      objects: listed.objects.map((object) => ({
        key: object.key,
        lastModified: object.uploaded.getTime(),
        size: object.size,
      })),
      truncated: listed.truncated,
    };
  });
