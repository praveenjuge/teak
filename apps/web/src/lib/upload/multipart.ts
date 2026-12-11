import { Effect } from "effect";
import { putParts, uploadStep } from "./pipeline";

export interface MultipartUploadDependencies {
  completeMultipartUpload: (args: {
    sessionId: string;
  }) => Effect.Effect<
    { etag: string; size: number; uploadKey: string },
    unknown
  >;
  prepareMultipartUpload: (args: {
    fileLastModified: number;
    fileName: string;
    fileSize: number;
    fileType: string;
  }) => Effect.Effect<MultipartUploadSession, unknown>;
  recordMultipartPart: (args: {
    etag: string;
    partNumber: number;
    sessionId: string;
    size: number;
  }) => Effect.Effect<unknown, unknown>;
}

interface MultipartUploadSession {
  partSize: number;
  partUrls: Array<{ partNumber: number; uploadUrl: string }>;
  sessionId: string;
  uploadedParts: number[];
  uploadKey: string;
}

/** Parts in flight at once for one large file. */
export const MULTIPART_CONCURRENCY = 3;

/**
 * Sends a large file in parts: opens (or resumes) its session, sends the
 * parts still missing three at a time, each retried on its own and recorded
 * as it lands, then joins them. Progress runs from 10 to 75.
 */
export const uploadMultipartFile = Effect.fn("upload.multipartFile")(
  function* ({
    dependencies,
    file,
    fileType,
    onProgress,
  }: {
    dependencies: MultipartUploadDependencies;
    file: File;
    fileType: string;
    onProgress: (progress: number) => void;
  }) {
    const session = yield* uploadStep("prepareMultipartUpload", () =>
      dependencies.prepareMultipartUpload({
        fileLastModified: file.lastModified,
        fileName: file.name,
        fileSize: file.size,
        fileType,
      })
    );
    const total = session.partUrls.length;
    yield* putParts({
      concurrency: MULTIPART_CONCURRENCY,
      contentType: fileType,
      file,
      onBytes: (_bytes, partsDone) =>
        onProgress(10 + Math.round((partsDone / total) * 65)),
      parts: session.partUrls.map(({ partNumber, uploadUrl }) => ({
        partNumber,
        url: uploadUrl,
      })),
      partSize: session.partSize,
      record: (part) =>
        uploadStep("recordMultipartPart", () =>
          dependencies.recordMultipartPart({
            ...part,
            sessionId: session.sessionId,
          })
        ),
    });
    const completed = yield* uploadStep("completeMultipartUpload", () =>
      dependencies.completeMultipartUpload({ sessionId: session.sessionId })
    );
    return { etag: completed.etag, uploadKey: completed.uploadKey };
  }
);
