import {
  FILES_PENDING_UPLOAD_STALE_AFTER_MS,
  FILES_USER_KEY_ROOTS,
  isPendingUploadKey,
} from "@teak/shared/files/storage";
import { Clock, Data, Effect, Schema } from "effect";
import { tryCall } from "../boundary/call";
import { freezeObject } from "../deletionGate/deletionGate";
import { indexFirst } from "../media/faststart";
import { InvalidOpInput, OpFailure } from "../ops/opFailure";
import {
  ObjectKey,
  objectKeyParam,
  opInput,
  optionalString,
  type RawOpParams,
  requiredString,
  sameUserKeys,
} from "../ops/opParams";
import type { FilesOpsEnv } from "../ops/ops";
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

const readKeys = opInput(
  Schema.Array(ObjectKey).check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(MAX_DISPATCH_DELETE_KEYS)
  ),
  "invalid_keys"
);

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
  Effect.flatMap(objectKeyParam(params), (key) =>
    multipartCreated(
      env,
      key,
      optionalString(params, "contentType") ?? "application/octet-stream"
    )
  );

interface CompleteMultipartRequest {
  expectedSize: number;
  key: string;
  parts: R2UploadedPart[];
  uploadId: string;
}

const readParts = opInput(
  Schema.Struct({
    expectedSize: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    parts: Schema.Array(Schema.Unknown).check(
      Schema.isNonEmpty(),
      Schema.isMaxLength(FILES_MULTIPART_MAX_PARTS)
    ),
  }),
  "invalid_parts"
);

const readPart = opInput(
  Schema.Struct({ etag: Schema.String, partNumber: Schema.Number }),
  "invalid_part"
);

const completeMultipartRequest = Effect.fnUntraced(function* (
  params: RawOpParams
): Effect.fn.Return<CompleteMultipartRequest, InvalidOpInput> {
  const { expectedSize, parts } = yield* readParts(params);
  const key = yield* objectKeyParam(params);
  const uploadId = yield* requiredString(params, "uploadId");
  return {
    expectedSize,
    key,
    parts: yield* Effect.forEach(parts, readPart),
    uploadId,
  };
});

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
  Effect.flatMap(completeMultipartRequest(params), (request) =>
    multipartCompleted(env, request)
  );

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

export const abortMultipart = Effect.fnUntraced(function* (
  env: FilesOpsEnv,
  params: RawOpParams
) {
  const key = yield* objectKeyParam(params);
  const uploadId = yield* requiredString(params, "uploadId");
  return yield* multipartAborted(env, key, uploadId);
});

export const freezeObjectOp = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.flatMap(objectKeyParam(params), (key) =>
    r2(key, () => freezeObject(env, key)).pipe(
      Effect.map((frozen) => ({ frozen }))
    )
  );

interface FinalizeUploadRequest {
  destinationKey: string;
  expectedEtag: string | null;
  expectedSize: unknown;
  readText: boolean;
  sourceKey: string;
}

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
    const reordered = yield* indexFirst(env.BUCKET, {
      contentType: source.httpMetadata?.contentType,
      etag: source.etag,
      key: sourceKey,
      size: source.size,
    });
    if (reordered) {
      yield* r2(sourceKey, () => source.body.cancel());
    }
    let content: string | undefined;
    let body: ReadableStream | Uint8Array = reordered ?? source.body;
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

export const finalizeUpload = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.flatMap(sameUserKeys(params), (keys) =>
    uploadFinalized(env, {
      ...keys,
      expectedEtag: optionalString(params, "expectedEtag"),
      expectedSize: params.expectedSize,
      readText: params.readText === true,
    })
  );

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
    const prefix = yield* requiredString(params, "prefix");
    if (!(FILES_USER_KEY_ROOTS as readonly string[]).includes(prefix)) {
      return yield* new InvalidOpInput("invalid_cleanup_params");
    }
    return yield* stalePendingUploadsCleaned(
      env,
      prefix,
      optionalString(params, "cursor"),
      yield* Clock.currentTimeMillis
    );
  });

export const deleteObject = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const key = yield* objectKeyParam(params);
    return yield* r2(key, () => env.BUCKET.delete(key)).pipe(
      Effect.as({ deleted: true as const })
    );
  });

export const deleteObjects = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const keys = [...new Set(yield* readKeys(params.keys))];
    // R2 treats missing objects as success for batch deletes.
    return yield* r2(keys[0] ?? "", () => env.BUCKET.delete(keys)).pipe(
      Effect.as({ deleted: keys.length })
    );
  });

export const headObject = (env: FilesOpsEnv, params: RawOpParams) =>
  Effect.gen(function* () {
    const key = yield* objectKeyParam(params);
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
    const prefix = yield* requiredString(params, "prefix");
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
