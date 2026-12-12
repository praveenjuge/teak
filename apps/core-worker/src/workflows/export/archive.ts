import {
  FILES_EXPORT_MANIFEST_VERSION,
  type FilesExportManifest,
} from "@teak/shared/files/storage";
import { Effect, Result, Stream } from "effect";
import { Zip } from "effect/encoding";
import { tryCall } from "../../boundary/call";
import { OpFailure, opError } from "../../opFailure";
import { sha256Hex } from "../../services/crypto";

const MISSING_FILE_MAX_ATTEMPTS = 2;

// R2 multipart parts (min 5 MiB except last). 32 MiB keeps peak memory low on
// the Workers runtime while capping part count far below limits even for the
// 5 GB export ceiling.
const PART_SIZE = 32 * 1024 * 1024;

export class ExportManifestInvalid extends OpFailure {
  constructor() {
    super("invalid_input", { message: "manifest_invalid" });
  }
}

export class ExportTooLarge extends OpFailure {
  constructor() {
    super("source_too_large", { message: "export_too_large" });
  }
}

export interface BuildExportResult {
  artifactBytes: number;
  filesIncluded: number;
  filesOmitted: number;
  omittedPaths: string[];
}

const base64ToBytes = (base64: string): Uint8Array =>
  Uint8Array.fromBase64(base64);

const isValidArchivePath = (path: string): boolean =>
  path.length > 0 &&
  !path.startsWith("/") &&
  !path.split("/").includes("..") &&
  !path.includes("\0");

export const parseExportManifest = (raw: string): FilesExportManifest => {
  const parsedResult = Result.try(() => JSON.parse(raw));
  if (Result.isFailure(parsedResult)) {
    throw new ExportManifestInvalid();
  }
  const parsed: unknown = parsedResult.success;
  const manifest = parsed as FilesExportManifest;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.v !== FILES_EXPORT_MANIFEST_VERSION ||
    !Array.isArray(manifest.entries) ||
    manifest.entries.length === 0 ||
    typeof manifest.maxBytes !== "number" ||
    !(manifest.maxBytes > 0)
  ) {
    throw new ExportManifestInvalid();
  }
  for (const entry of manifest.entries) {
    if (!entry || typeof entry.path !== "string") {
      throw new ExportManifestInvalid();
    }
    if (!isValidArchivePath(entry.path)) {
      throw new ExportManifestInvalid();
    }
    if (entry.contentBase64 === undefined && !entry.storageKey) {
      throw new ExportManifestInvalid();
    }
  }
  return manifest;
};

const storage = <A>(run: () => PromiseLike<A>) =>
  tryCall({ try: run, catch: opError });

const readWithRetry = Effect.fnUntraced(function* (
  bucket: R2Bucket,
  key: string
) {
  for (let attempt = 0; attempt < MISSING_FILE_MAX_ATTEMPTS; attempt += 1) {
    const object = yield* storage(() => bucket.get(key));
    if (object) {
      return object;
    }
  }
  return null;
});

const collectZipInputs = (
  bucket: R2Bucket,
  manifest: FilesExportManifest,
  lastModified: Date,
  stats: {
    filesIncluded: number;
    filesOmitted: number;
    omittedPaths: string[];
    totalBytes: number;
  }
) =>
  Stream.fromIterable(manifest.entries, { chunkSize: 1 }).pipe(
    Stream.mapEffect(
      Effect.fnUntraced(function* (
        entry: FilesExportManifest["entries"][number]
      ) {
        if (entry.contentBase64 !== undefined) {
          const bytes = base64ToBytes(entry.contentBase64);
          stats.totalBytes += bytes.byteLength;
          if (stats.totalBytes > manifest.maxBytes) {
            return yield* new ExportTooLarge();
          }
          return { name: entry.path, input: bytes, lastModified };
        }

        const key = entry.storageKey as string;
        const object = yield* readWithRetry(bucket, key);
        if (!object || object.size === 0) {
          if (object) {
            yield* Effect.ignore(storage(() => object.body.cancel()));
          }
          stats.filesOmitted += 1;
          stats.omittedPaths.push(entry.path);
          return null;
        }
        stats.totalBytes += object.size;
        if (stats.totalBytes > manifest.maxBytes) {
          yield* storage(() => object.body.cancel());
          return yield* new ExportTooLarge();
        }
        stats.filesIncluded += 1;
        return {
          name: entry.path,
          input: object.body,
          lastModified,
          size: object.size,
        };
      })
    ),
    Stream.filter((input) => input !== null)
  );

/** Stored entries keep resumed archives byte-identical across attempts. */
const zipArchive = (inputs: ReturnType<typeof collectZipInputs>) =>
  inputs.pipe(
    Stream.map((zipInput) => {
      if (zipInput.size !== undefined) {
        const { input } = zipInput;
        return Zip.fileStream(
          zipInput.name,
          Stream.fromReadableStream({
            evaluate: () => input,
            onError: opError,
          }),
          {
            method: "Store",
            mtime: zipInput.lastModified,
            size: zipInput.size,
          }
        );
      }
      return Zip.file(zipInput.name, zipInput.input, {
        method: "Store",
        mtime: zipInput.lastModified,
      });
    }),
    Stream.pipeThroughChannel(Zip.encode()),
    Stream.mapError((error) =>
      error._tag === "ZipError" ? opError(error) : error
    )
  );

export const buildExportIntoBucket = Effect.fnUntraced(function* (
  bucket: R2Bucket,
  manifestKey: string,
  artifactKey: string,
  fileName: string,
  // Tests pass a small size so a few kilobytes span several parts.
  partSize = PART_SIZE
) {
  const manifestObject = yield* storage(() => bucket.get(manifestKey));
  if (!manifestObject) {
    return yield* new ExportManifestInvalid();
  }
  const raw = yield* storage(() => manifestObject.text());
  const manifest = yield* Effect.try({
    try: () => parseExportManifest(raw),
    catch: opError,
  });
  const manifestEtag = manifestObject.httpEtag;
  const checkpointKey = `${artifactKey}.checkpoint.json`;
  const resultKey = `${artifactKey}.result.json`;
  const cachedResult = yield* storage(() => bucket.get(resultKey));
  if (cachedResult) {
    const cached = (yield* storage(() =>
      cachedResult.json()
    )) as BuildExportResult & {
      manifestEtag: string;
    };
    if (
      cached.manifestEtag === manifestEtag &&
      (yield* storage(() => bucket.head(artifactKey)))
    ) {
      return cached;
    }
  }

  type CheckpointPart = R2UploadedPart & { sha256?: string; size: number };
  type Checkpoint = BuildExportResult & {
    artifactBytes: number;
    completeReady: boolean;
    // Every entry carries this time, so a resumed attempt rebuilds the same
    // bytes instead of stamping entries with the time of the retry.
    lastModified?: number;
    manifestEtag: string;
    parts: CheckpointPart[];
    uploadId: string;
  };
  let checkpoint: Checkpoint | null = null;
  const checkpointObject = yield* storage(() => bucket.get(checkpointKey));
  if (checkpointObject) {
    const candidate = (yield* storage(() =>
      checkpointObject.json()
    )) as Checkpoint;
    if (candidate.manifestEtag === manifestEtag) {
      checkpoint = candidate;
    }
  }

  if (
    checkpoint?.completeReady &&
    (yield* storage(() => bucket.head(artifactKey)))
  ) {
    const result = {
      artifactBytes: checkpoint.artifactBytes,
      filesIncluded: checkpoint.filesIncluded,
      filesOmitted: checkpoint.filesOmitted,
      omittedPaths: checkpoint.omittedPaths,
    };
    yield* storage(() =>
      bucket.put(
        resultKey,
        new Blob([JSON.stringify({ ...result, manifestEtag })]),
        { httpMetadata: { contentType: "application/json" } }
      )
    );
    yield* storage(() => bucket.delete(checkpointKey));
    return result;
  }

  const mpu = checkpoint
    ? bucket.resumeMultipartUpload(artifactKey, checkpoint.uploadId)
    : yield* storage(() =>
        bucket.createMultipartUpload(artifactKey, {
          httpMetadata: {
            contentType: "application/zip",
            contentDisposition: `attachment; filename="${fileName.replace(/["\\]/g, "")}"`,
          },
        })
      );

  const stats = {
    filesIncluded: 0,
    filesOmitted: 0,
    omittedPaths: [] as string[],
    totalBytes: 0,
  };

  const lastModified = checkpoint?.lastModified ?? Date.now();
  const zipStream = zipArchive(
    collectZipInputs(bucket, manifest, new Date(lastModified), stats)
  );

  const buffer = new Uint8Array(partSize);
  let fill = 0;
  let artifactBytes = 0;
  const checkpointParts = checkpoint?.parts ?? [];
  const uploadedParts: CheckpointPart[] = [];
  let nextPartNumber = 1;

  const flushPart = Effect.fnUntraced(function* (bytes: Uint8Array) {
    // A resumed attempt rebuilds the archive from the start, and its bytes can
    // differ from the first attempt's (a file that read as missing, say). Reuse
    // a checkpointed part only when its content is identical; otherwise upload
    // the rebuilt part over it.
    const sha256 = yield* sha256Hex(bytes);
    const existing = checkpointParts[nextPartNumber - 1];
    if (existing?.sha256 === sha256) {
      uploadedParts.push(existing);
    } else {
      // uploadPart requires a stable copy; slice() detaches from our scratch
      // buffer so it can be reused immediately afterwards.
      const part = yield* storage(() =>
        mpu.uploadPart(nextPartNumber, bytes.slice())
      );
      uploadedParts.push({ ...part, sha256, size: bytes.byteLength });
      yield* storage(() =>
        bucket.put(
          checkpointKey,
          new Blob([
            JSON.stringify({
              artifactBytes: artifactBytes + bytes.byteLength,
              completeReady: false,
              filesIncluded: stats.filesIncluded,
              filesOmitted: stats.filesOmitted,
              lastModified,
              manifestEtag,
              omittedPaths: stats.omittedPaths,
              parts: [
                ...uploadedParts,
                ...checkpointParts.slice(nextPartNumber),
              ],
              uploadId: mpu.uploadId,
            } satisfies Checkpoint),
          ]),
          { httpMetadata: { contentType: "application/json" } }
        )
      );
    }
    artifactBytes += bytes.byteLength;
    nextPartNumber += 1;
  });

  yield* Stream.runForEach(
    zipStream,
    Effect.fnUntraced(function* (value: Uint8Array) {
      let offset = 0;
      while (offset < value.length) {
        const take = Math.min(partSize - fill, value.length - offset);
        buffer.set(value.subarray(offset, offset + take), fill);
        fill += take;
        offset += take;
        if (fill === partSize) {
          yield* flushPart(buffer.subarray(0, fill));
          fill = 0;
        }
      }
    })
  );
  if (fill > 0) {
    yield* flushPart(buffer.subarray(0, fill));
  } else if (uploadedParts.length === 0) {
    yield* flushPart(buffer.subarray(0, 0));
  }

  const result = {
    artifactBytes,
    filesIncluded: stats.filesIncluded,
    filesOmitted: stats.filesOmitted,
    omittedPaths: stats.omittedPaths,
  };
  yield* storage(() =>
    bucket.put(
      checkpointKey,
      new Blob([
        JSON.stringify({
          ...result,
          completeReady: true,
          lastModified,
          manifestEtag,
          parts: uploadedParts,
          uploadId: mpu.uploadId,
        } satisfies Checkpoint),
      ]),
      { httpMetadata: { contentType: "application/json" } }
    )
  );
  yield* storage(() => mpu.complete(uploadedParts));
  yield* storage(() =>
    bucket.put(
      resultKey,
      new Blob([JSON.stringify({ ...result, manifestEtag })]),
      { httpMetadata: { contentType: "application/json" } }
    )
  );
  yield* storage(() => bucket.delete(checkpointKey));
  return result;
});
