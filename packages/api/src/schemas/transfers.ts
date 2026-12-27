import { FILES_IMPORT_MODES } from "@teak/shared/files/limits";
import { Schema } from "effect";
import { isProcessing, strictStruct } from "../schema";
import { UploadCard, uploadedCardFields } from "./cards";

const fileFacts = {
  fileName: Schema.String,
  fileSize: Schema.Finite,
  fileLastModified: Schema.Finite.annotate({
    description: "The file's last change (Unix ms)",
  }),
};

const part = strictStruct({
  partNumber: Schema.Finite.check(Schema.isInt()).check(
    Schema.isGreaterThanOrEqualTo(1)
  ),
  etag: Schema.String,
  size: Schema.Finite,
});

export const PrepareMultipartUploadRequest = strictStruct({
  ...fileFacts,
  fileType: Schema.String,
  card: Schema.optionalKey(UploadCard),
});

export const MultipartUploadSession = Schema.Struct({
  sessionId: Schema.String,
  uploadKey: Schema.String,
  partSize: Schema.Finite.check(Schema.isInt()),
  partUrls: Schema.Array(
    Schema.Struct({
      partNumber: Schema.Finite.check(Schema.isInt()),
      uploadUrl: Schema.String,
    })
  ),
  uploadedParts: Schema.Array(Schema.Finite.check(Schema.isInt())),
  ...uploadedCardFields,
});

export const RecordPartRequest = part;

export const CompletedUpload = Schema.Struct({
  uploadKey: Schema.String.annotate({
    description: "The file's key, for createCard",
  }),
  etag: Schema.String,
  size: Schema.Finite,
  ...uploadedCardFields,
});

export const CreateImportRequest = strictStruct({
  ...fileFacts,
  mode: Schema.Literals(FILES_IMPORT_MODES),
});

export const ResumeImportRequest = strictStruct(fileFacts);

/** An import's upload: where to send each part, and the parts already in. */
export const ImportUpload = Schema.Struct({
  id: Schema.String,
  partSize: Schema.Finite.check(Schema.isInt()),
  parts: Schema.Array(
    Schema.Struct({
      partNumber: Schema.Finite.check(Schema.isInt()),
      url: Schema.String,
    })
  ),
  uploadedParts: Schema.Array(Schema.Finite.check(Schema.isInt())),
});

export const Canceled = Schema.Struct({ canceled: Schema.Boolean });

/** An import and how far it has got. */
export const Import = Schema.Struct({
  id: Schema.String,
  mode: Schema.Literals(FILES_IMPORT_MODES),
  status: Schema.Literals([
    "uploading",
    "queued",
    "parsing",
    "importing",
    "completed",
    "failed",
    "canceled",
  ]),
  isProcessing: Schema.optionalKey(isProcessing),
  phase: Schema.String,
  ...fileFacts,
  parsedCount: Schema.Finite.check(Schema.isInt()),
  processedCount: Schema.Finite.check(Schema.isInt()),
  createdCount: Schema.Finite.check(Schema.isInt()),
  skippedCount: Schema.Finite.check(Schema.isInt()),
  failedCount: Schema.Finite.check(Schema.isInt()),
  failureClass: Schema.optionalKey(
    Schema.String.annotate({ description: "Why a failed import stopped" })
  ),
  reportAvailable: Schema.Boolean.annotate({
    description: "A report of the items that failed can be downloaded",
  }),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  completedAt: Schema.optionalKey(Schema.Finite),
});

export const LatestImport = Schema.Struct({ import: Schema.NullOr(Import) });

export const ImportFailures = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      sourceIndex: Schema.Finite.check(Schema.isInt()),
      item: Schema.String,
      reason: Schema.String,
    })
  ),
});

export const DownloadLink = Schema.Struct({
  url: Schema.String,
  expiresInSeconds: Schema.optionalKey(Schema.Finite),
});
