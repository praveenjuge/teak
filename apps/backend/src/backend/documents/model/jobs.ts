import { Schema } from "effect";
import { IdOf } from "./ids";

// What people start and wait for: imports, exports, uploads, pasted links,
// tag changes.

export const importJobs = Schema.Struct({
  id: IdOf("importJobs"),
  creationTime: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
  sourceEtag: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  workflowId: Schema.optional(Schema.String),
  cancelRequested: Schema.optional(Schema.Boolean),
  failureClass: Schema.optional(Schema.String),
  completionClaim: Schema.optional(
    Schema.Struct({
      expiresAt: Schema.Number,
      token: Schema.String,
    })
  ),
  reportKey: Schema.optional(Schema.String),
  stagedItems: Schema.optional(
    Schema.Struct({
      cursor: Schema.Union([Schema.Number, Schema.Null]),
      offset: Schema.Number,
      part: Schema.Number,
      pages: Schema.Number,
      parts: Schema.Number,
    })
  ),
  status: Schema.Literals([
    "completed",
    "failed",
    "canceled",
    "uploading",
    "queued",
    "parsing",
    "importing",
  ]),
  updatedAt: Schema.Number,
  fileSize: Schema.Number,
  fileName: Schema.String,
  createdAt: Schema.Number,
  phase: Schema.String,
  sourceKey: Schema.String,
  processedCount: Schema.Number,
  mode: Schema.Literals([
    "archive",
    "bookmarks",
    "pocket",
    "raindrop",
    "instapaper",
    "readwise",
    "omnivore",
    "linkwarden",
    "mymind",
    "csv",
    "links",
  ]),
  fileLastModified: Schema.Number,
  parsedCount: Schema.Number,
  createdCount: Schema.Number,
  skippedCount: Schema.Number,
  failedCount: Schema.Number,
});

export const importJobItems = Schema.Struct({
  id: IdOf("importJobItems"),
  creationTime: Schema.Number,
  url: Schema.optional(Schema.String),
  urlKey: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  notes: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  isArchived: Schema.optional(Schema.Boolean),
  folders: Schema.optional(Schema.Array(Schema.String)),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  fileSize: Schema.optional(Schema.Number),
  fileName: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  duration: Schema.optional(Schema.Number),
  metadataTitle: Schema.optional(Schema.String),
  colors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.optional(Schema.String),
        rgb: Schema.optional(
          Schema.Struct({
            r: Schema.Number,
            g: Schema.Number,
            b: Schema.Number,
          })
        ),
        hsl: Schema.optional(
          Schema.Struct({
            h: Schema.Number,
            s: Schema.Number,
            l: Schema.Number,
          })
        ),
        hex: Schema.String,
      })
    )
  ),
  cardId: Schema.optional(IdOf("cards")),
  failureCode: Schema.optional(Schema.String),
  importedCreatedAt: Schema.optional(Schema.Number),
  importedSavedAt: Schema.optional(Schema.Number),
  importedCompletedAt: Schema.optional(Schema.Number),
  importedPinPosition: Schema.optional(Schema.Number),
  filePath: Schema.optional(Schema.String),
  extractedFileKey: Schema.optional(Schema.String),
  failureReason: Schema.optional(Schema.String),
  type: Schema.Literals([
    "text",
    "link",
    "image",
    "video",
    "audio",
    "document",
    "palette",
    "quote",
  ]),
  content: Schema.String,
  status: Schema.Literals(["pending", "failed", "created", "skipped"]),
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  jobId: IdOf("importJobs"),
  sourceIndex: Schema.Number,
});

export const exportJobs = Schema.Struct({
  id: IdOf("exportJobs"),
  creationTime: Schema.Number,
  expiresAt: Schema.optional(Schema.Number),
  completedAt: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.Number),
  stage: Schema.optional(Schema.Literals(["snapshotting", "archiving"])),
  workflowId: Schema.optional(Schema.String),
  cancelRequested: Schema.optional(Schema.Boolean),
  artifactKey: Schema.optional(Schema.String),
  artifactBytes: Schema.optional(Schema.Number),
  cardCount: Schema.optional(Schema.Number),
  filesIncluded: Schema.optional(Schema.Number),
  filesOmitted: Schema.optional(Schema.Number),
  processedCount: Schema.optional(Schema.Number),
  failureClass: Schema.optional(
    Schema.Literals([
      "canceled",
      "cap_exceeded",
      "archive_failed",
      "storage_failed",
      "unknown",
    ])
  ),
  quotaCountedAt: Schema.optional(Schema.Number),
  status: Schema.Literals([
    "pending",
    "failed",
    "ready",
    "running",
    "canceled",
    "expired",
  ]),
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
});

export const fileUploadSessions = Schema.Struct({
  id: IdOf("fileUploadSessions"),
  creationTime: Schema.Number,
  teakUserId: Schema.optional(Schema.String),
  identityKey: Schema.optional(Schema.String),
  importJobId: Schema.optional(IdOf("importJobs")),
  completedEtag: Schema.optional(Schema.String),
  completedSize: Schema.optional(Schema.Number),
  expiresAt: Schema.Number,
  status: Schema.Literals(["completed", "uploading", "aborted"]),
  updatedAt: Schema.Number,
  fileSize: Schema.Number,
  fileName: Schema.String,
  createdAt: Schema.Number,
  sourceKey: Schema.String,
  fileLastModified: Schema.Number,
  uploadId: Schema.String,
  parts: Schema.Array(
    Schema.Struct({
      size: Schema.Number,
      partNumber: Schema.Number,
      etag: Schema.String,
    })
  ),
  fileType: Schema.String,
  partSize: Schema.Number,
});

export const pendingFileCards = Schema.Struct({
  id: IdOf("pendingFileCards"),
  creationTime: Schema.Number,
  sourceKey: Schema.String,
  saveId: Schema.optional(Schema.String),
  fileName: Schema.String,
  fileSize: Schema.Number,
  fileType: Schema.String,
  card: Schema.Struct({
    cardType: Schema.optional(Schema.String),
    content: Schema.optional(Schema.String),
    fileFacts: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
    notes: Schema.optional(Schema.String),
    tags: Schema.optional(Schema.Array(Schema.String)),
  }),
  source: Schema.String,
  cardId: Schema.optional(IdOf("cards")),
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
});

export const linkPasteJobs = Schema.Struct({
  id: IdOf("linkPasteJobs"),
  creationTime: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  status: Schema.Literals(["failed", "done", "running", "stopped_at_limit"]),
  updatedAt: Schema.Number,
  failed: Schema.Number,
  createdAt: Schema.Number,
  attempts: Schema.Number,
  total: Schema.Number,
  urls: Schema.Array(Schema.String),
  omittedOverLimit: Schema.Number,
  omittedRepeats: Schema.Number,
  omittedUnsafe: Schema.Number,
  nextIndex: Schema.Number,
  created: Schema.Number,
  resaved: Schema.Number,
});

export const tagOperations = Schema.Struct({
  id: IdOf("tagOperations"),
  creationTime: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.String),
  to: Schema.optional(Schema.String),
  pass: Schema.optional(Schema.Number),
  passChanged: Schema.optional(Schema.Number),
  status: Schema.Literals(["completed", "failed", "running"]),
  updatedAt: Schema.Number,
  kind: Schema.Literals(["rename", "merge", "delete"]),
  createdAt: Schema.Number,
  from: Schema.String,
  total: Schema.Number,
  processed: Schema.Number,
  changed: Schema.Number,
});
