import type { V1Input } from "@teak/api/operations";
import { Effect } from "effect";
import { putParts, uploadStep } from "./pipeline";

/** The card an upload asks for: Teak makes it once the whole file is in. */
export type UploadCard = NonNullable<V1Input<"createUpload">["body"]["card"]>;

export interface MultipartUploadDependencies {
  completeMultipartUpload: (args: {
    sessionId: string;
  }) => Effect.Effect<
    { cardId?: string; etag: string; size: number; uploadKey: string },
    unknown
  >;
  prepareMultipartUpload: (args: {
    card: UploadCard;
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
  /** Set when an earlier try already made the card. */
  cardId?: string;
  partSize: number;
  partUrls: Array<{ partNumber: number; uploadUrl: string }>;
  sessionId: string;
  uploadedParts: number[];
  uploadKey: string;
}

export const MULTIPART_CONCURRENCY = 3;

export const uploadMultipartFile = Effect.fn("upload.multipartFile")(
  function* ({
    card,
    dependencies,
    file,
    fileType,
    onProgress,
  }: {
    card: UploadCard;
    dependencies: MultipartUploadDependencies;
    file: File;
    fileType: string;
    onProgress: (progress: number) => Effect.Effect<void>;
  }) {
    const session = yield* uploadStep("prepareMultipartUpload", () =>
      dependencies.prepareMultipartUpload({
        card,
        fileLastModified: file.lastModified,
        fileName: file.name,
        fileSize: file.size,
        fileType,
      })
    );
    if (session.cardId) {
      return { cardId: session.cardId, uploadKey: session.uploadKey };
    }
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
    return {
      cardId: completed.cardId,
      etag: completed.etag,
      uploadKey: completed.uploadKey,
    };
  }
);
