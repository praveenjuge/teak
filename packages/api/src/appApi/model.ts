import { Schema } from "effect";

// The documents the backend stores, by table, as the apps and Workers see
// them: one Effect Schema per table (`TABLES`), and `Doc<T>` read from it.
// Frozen from Convex's inferred types when Teak left Convex (Dec 2026);
// edited by hand from here on, with the backend code that stores them
// (`apps/core-worker/src/backend`).

export type TableName =
  | "users"
  | "devPushLeases"
  | "appApiSessions"
  | "workosConsents"
  | "folders"
  | "cards"
  | "exportJobs"
  | "importJobs"
  | "accountDeletionStates"
  | "workflowDispatches"
  | "cardEmbeddings"
  | "sweepCursors"
  | "semanticSearchResults"
  | "searchRelevanceResults"
  | "folderRuleRuns"
  | "folderRuleApplications"
  | "folderRuleRunChanges"
  | "folderCards"
  | "tagOperations"
  | "accountStorageObjects"
  | "cardSearchDocuments"
  | "cardTextContents"
  | "inboundEmailSettings"
  | "inboundEmailReceipts"
  | "cardLinks"
  | "highlights"
  | "linkedPdfs"
  | "linkChecks"
  | "linkPasteJobs"
  | "cardSearchTags"
  | "operationalRetentionStates"
  | "apiIdempotencyKeys"
  | "cardTombstones"
  | "apiKeyAuthCache"
  | "importJobItems"
  | "fileUploadSessions"
  | "pendingFileCards";

/** A document ID: a string tagged with its table. */
export type Id<T extends TableName> = string & { __tableName: T };

/** A field holding an ID of `table`'s documents. */
const IdOf = <T extends TableName>(table: T) =>
  Schema.declare(
    (input: unknown): input is Id<T> => typeof input === "string",
    {
      identifier: `Id<${table}>`,
      table,
    }
  );

const accountDeletionStates = Schema.Struct({
  _id: IdOf("accountDeletionStates"),
  _creationTime: Schema.Number,
  workosUserId: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
  initiationProvider: Schema.optional(Schema.Literal("workos")),
  stage: Schema.optional(Schema.Number),
  localConsentCursor: Schema.optional(Schema.String),
  writerTable: Schema.optional(Schema.Literals(["exportJobs", "importJobs"])),
  writerCursor: Schema.optional(Schema.String),
  writersPrepared: Schema.optional(Schema.Boolean),
  storageProgress: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals([
        "cards",
        "imports",
        "exports",
        "uploads",
        "objects",
      ]),
      fingerprint: Schema.String,
      offset: Schema.Number,
    })
  ),
  workflowId: Schema.optional(Schema.String),
  nextAttemptAt: Schema.optional(Schema.Number),
  failureCode: Schema.optional(Schema.String),
  userId: Schema.String,
  startedAt: Schema.Number,
});

const accountStorageObjects = Schema.Struct({
  _id: IdOf("accountStorageObjects"),
  _creationTime: Schema.Number,
  exportJobId: Schema.optional(IdOf("exportJobs")),
  userId: Schema.String,
  key: Schema.String,
});

const apiIdempotencyKeys = Schema.Struct({
  _id: IdOf("apiIdempotencyKeys"),
  _creationTime: Schema.Number,
  leaseToken: Schema.optional(Schema.String),
  expiresAt: Schema.Number,
  userId: Schema.String,
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  state: Schema.Literals(["pending", "completed"]),
  keyHash: Schema.String,
  method: Schema.String,
  path: Schema.String,
  requestHash: Schema.String,
  responseStatus: Schema.Number,
  responseBody: Schema.Any,
});

const apiKeyAuthCache = Schema.Struct({
  _id: IdOf("apiKeyAuthCache"),
  _creationTime: Schema.Number,
  userId: Schema.String,
  tokenHash: Schema.String,
  keyId: Schema.String,
  rateLimitKey: Schema.String,
  verifiedAt: Schema.Number,
});

const appApiSessions = Schema.Struct({
  _id: IdOf("appApiSessions"),
  _creationTime: Schema.Number,
  sessionId: Schema.String,
  firstSeenAt: Schema.Number,
});

const cardEmbeddings = Schema.Struct({
  _id: IdOf("cardEmbeddings"),
  _creationTime: Schema.Number,
  attempts: Schema.optional(Schema.Number),
  shard: Schema.optional(Schema.Number),
  namespace: Schema.optional(Schema.String),
  hash: Schema.optional(Schema.String),
  embeddedAt: Schema.optional(Schema.Number),
  dueAt: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  pendingVectorDeleteAt: Schema.optional(Schema.Number),
  leaseUntil: Schema.optional(Schema.Number),
  cardId: IdOf("cards"),
});

const cardLinks = Schema.Struct({
  _id: IdOf("cardLinks"),
  _creationTime: Schema.Number,
  createdAt: Schema.Number,
  fromCardId: IdOf("cards"),
  toCardId: IdOf("cards"),
});

const cardSearchDocuments = Schema.Struct({
  _id: IdOf("cardSearchDocuments"),
  _creationTime: Schema.Number,
  urlHost: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  isDeleted: Schema.optional(Schema.Boolean),
  isArchived: Schema.optional(Schema.Literal(true)),
  isHidden: Schema.optional(Schema.Literal(true)),
  ocrText: Schema.optional(Schema.String),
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
  cardId: IdOf("cards"),
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  searchableText: Schema.String,
  sourceUpdatedAt: Schema.Number,
  cardCreationTime: Schema.Number,
});

const cardSearchTags = Schema.Struct({
  _id: IdOf("cardSearchTags"),
  _creationTime: Schema.Number,
  label: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  isDeleted: Schema.optional(Schema.Boolean),
  isArchived: Schema.optional(Schema.Literal(true)),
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
  cardId: IdOf("cards"),
  tag: Schema.String,
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  sourceUpdatedAt: Schema.Number,
});

const cards = Schema.Struct({
  _id: IdOf("cards"),
  _creationTime: Schema.Number,
  deletedAt: Schema.optional(Schema.Number),
  url: Schema.optional(Schema.String),
  urlHost: Schema.optional(Schema.String),
  urlKey: Schema.optional(Schema.String),
  sourceUrl: Schema.optional(Schema.String),
  sourceTitle: Schema.optional(Schema.String),
  shuffleKey: Schema.optional(Schema.Number),
  fileKey: Schema.optional(Schema.String),
  thumbnailKey: Schema.optional(Schema.String),
  scrubKey: Schema.optional(Schema.String),
  workflowArtifactKeys: Schema.optional(Schema.Array(Schema.String)),
  previewKey: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  notes: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  openedAt: Schema.optional(Schema.Number),
  revisitedAt: Schema.optional(Schema.Number),
  pinPosition: Schema.optional(Schema.Number),
  isDeleted: Schema.optional(Schema.Boolean),
  isArchived: Schema.optional(Schema.Literal(true)),
  archivedAt: Schema.optional(Schema.Number),
  completedAt: Schema.optional(Schema.Number),
  goneAt: Schema.optional(Schema.Number),
  isHidden: Schema.optional(Schema.Literal(true)),
  folderIds: Schema.optional(Schema.Array(IdOf("folders"))),
  article: Schema.optional(
    Schema.Union([
      Schema.Struct({
        title: Schema.optional(Schema.String),
        byline: Schema.optional(Schema.String),
        lang: Schema.optional(Schema.String),
        truncated: Schema.optional(Schema.Literal(true)),
        status: Schema.Literal("ready"),
        wordCount: Schema.Number,
        textKey: Schema.String,
        imageKeys: Schema.Array(Schema.String),
        readingMinutes: Schema.Number,
        extractedAt: Schema.Number,
      }),
      Schema.Struct({
        status: Schema.Literal("none"),
        extractedAt: Schema.Number,
      }),
    ])
  ),
  metadata: Schema.optional(
    Schema.Struct({
      source: Schema.optional(Schema.String),
      linkPreview: Schema.optional(
        Schema.Struct({
          url: Schema.optional(Schema.String),
          source: Schema.optional(Schema.String),
          status: Schema.optional(Schema.Literals(["success", "error"])),
          error: Schema.optional(
            Schema.Struct({
              type: Schema.optional(Schema.String),
              message: Schema.optional(Schema.String),
              details: Schema.optional(Schema.Any),
            })
          ),
          fetchedAt: Schema.optional(Schema.Number),
          finalUrl: Schema.optional(Schema.String),
          canonicalUrl: Schema.optional(Schema.String),
          title: Schema.optional(Schema.String),
          description: Schema.optional(Schema.String),
          media: Schema.optional(
            Schema.Array(
              Schema.Struct({
                storageKey: Schema.optional(Schema.String),
                contentType: Schema.optional(Schema.String),
                width: Schema.optional(Schema.Number),
                height: Schema.optional(Schema.Number),
                posterStorageKey: Schema.optional(Schema.String),
                posterUpdatedAt: Schema.optional(Schema.Number),
                posterContentType: Schema.optional(Schema.String),
                posterWidth: Schema.optional(Schema.Number),
                posterHeight: Schema.optional(Schema.Number),
                type: Schema.Literals(["image", "video"]),
                updatedAt: Schema.Number,
              })
            )
          ),
          imageUrl: Schema.optional(Schema.String),
          imageStorageKey: Schema.optional(Schema.String),
          imageUpdatedAt: Schema.optional(Schema.Number),
          imageWidth: Schema.optional(Schema.Number),
          imageHeight: Schema.optional(Schema.Number),
          faviconUrl: Schema.optional(Schema.String),
          siteName: Schema.optional(Schema.String),
          author: Schema.optional(Schema.String),
          publisher: Schema.optional(Schema.String),
          publishedAt: Schema.optional(Schema.String),
          screenshotStorageKey: Schema.optional(Schema.String),
          screenshotUpdatedAt: Schema.optional(Schema.Number),
          screenshotWidth: Schema.optional(Schema.Number),
          screenshotHeight: Schema.optional(Schema.Number),
          screenshotBytes: Schema.optional(Schema.Number),
          raw: Schema.optional(Schema.Any),
          rawStorageKey: Schema.optional(Schema.String),
          rawSha256: Schema.optional(Schema.String),
          categoryHint: Schema.optional(
            Schema.Literals([
              "book",
              "movie",
              "tv",
              "article",
              "news",
              "podcast",
              "music",
              "product",
              "recipe",
              "course",
              "research",
              "event",
              "software",
              "design_portfolio",
              "place",
              "typeface",
              "social_post",
              "app",
              "game",
              "repo",
              "other",
            ])
          ),
        })
      ),
      linkCategory: Schema.optional(
        Schema.Struct({
          imageUrl: Schema.optional(Schema.String),
          raw: Schema.optional(Schema.Any),
          rawStorageKey: Schema.optional(Schema.String),
          rawSha256: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          detectedProvider: Schema.optional(Schema.String),
          facts: Schema.optional(
            Schema.Array(
              Schema.Struct({
                icon: Schema.optional(Schema.String),
                label: Schema.String,
                value: Schema.String,
              })
            )
          ),
          price: Schema.optional(
            Schema.Struct({
              currency: Schema.optional(Schema.String),
              amount: Schema.Number,
            })
          ),
          pdfUrl: Schema.optional(Schema.String),
          rawHasStructured: Schema.optional(Schema.Boolean),
          rawStructuredFetchedAt: Schema.optional(Schema.Number),
          sourceUrl: Schema.String,
          fetchedAt: Schema.Number,
          category: Schema.Literals([
            "book",
            "movie",
            "tv",
            "article",
            "news",
            "podcast",
            "music",
            "product",
            "recipe",
            "course",
            "research",
            "event",
            "software",
            "design_portfolio",
            "place",
            "typeface",
            "social_post",
            "app",
            "game",
            "repo",
            "other",
          ]),
        })
      ),
    })
  ),
  fileMetadata: Schema.optional(
    Schema.Struct({
      width: Schema.optional(Schema.Number),
      height: Schema.optional(Schema.Number),
      fileSize: Schema.optional(Schema.Number),
      fileName: Schema.optional(Schema.String),
      mimeType: Schema.optional(Schema.String),
      extension: Schema.optional(Schema.String),
      kind: Schema.optional(
        Schema.Literals([
          "text",
          "image",
          "audio",
          "source",
          "archive",
          "design",
          "markdown",
          "motion",
          "office",
          "pdf",
          "tokens",
        ])
      ),
      language: Schema.optional(Schema.String),
      duration: Schema.optional(Schema.Number),
      preview: Schema.optional(
        Schema.Struct({
          animated: Schema.optional(Schema.Boolean),
          archiveDirectoryCount: Schema.optional(Schema.Number),
          archiveFileCount: Schema.optional(Schema.Number),
          characterCount: Schema.optional(Schema.Number),
          colorVariableCount: Schema.optional(Schema.Number),
          compressedBytes: Schema.optional(Schema.Number),
          headingCount: Schema.optional(Schema.Number),
          inspectedEntryCount: Schema.optional(Schema.Number),
          lineCount: Schema.optional(Schema.Number),
          slideCount: Schema.optional(Schema.Number),
          uncompressedBytes: Schema.optional(Schema.Number),
          wordCount: Schema.optional(Schema.Number),
        })
      ),
      exif: Schema.optional(
        Schema.Struct({
          exposureTime: Schema.optional(Schema.Number),
          fNumber: Schema.optional(Schema.Number),
          focalLength: Schema.optional(Schema.Number),
          iso: Schema.optional(Schema.Number),
          latitude: Schema.optional(Schema.Number),
          longitude: Schema.optional(Schema.Number),
          make: Schema.optional(Schema.String),
          model: Schema.optional(Schema.String),
          takenAtClock: Schema.optional(Schema.Number),
          takenAtOffset: Schema.optional(Schema.Number),
        })
      ),
      scrub: Schema.optional(
        Schema.Struct({
          frames: Schema.Number,
          frameWidth: Schema.Number,
          frameHeight: Schema.Number,
        })
      ),
      waveform: Schema.optional(
        Schema.Struct({
          grid: Schema.Array(Schema.Number),
          detail: Schema.Array(Schema.Number),
        })
      ),
      processing: Schema.optional(
        Schema.Struct({
          generatedAt: Schema.Number,
          processorVersion: Schema.String,
          sourceEtag: Schema.String,
          transformVersion: Schema.String,
        })
      ),
      recordingTimestamp: Schema.optional(Schema.Number),
    })
  ),
  metadataStatus: Schema.optional(
    Schema.Literals(["pending", "completed", "failed"])
  ),
  metadataTitle: Schema.optional(Schema.String),
  metadataTitleEdited: Schema.optional(Schema.Boolean),
  thumbnailOverride: Schema.optional(
    Schema.Struct({
      storageKey: Schema.String,
      updatedAt: Schema.Number,
      width: Schema.Number,
      height: Schema.Number,
    })
  ),
  previousThumbnailOverride: Schema.optional(
    Schema.Struct({
      deletionJobId: Schema.optional(Schema.String),
      override: Schema.Union([
        Schema.Struct({
          storageKey: Schema.String,
          updatedAt: Schema.Number,
          width: Schema.Number,
          height: Schema.Number,
        }),
        Schema.Null,
      ]),
      changeId: Schema.String,
      deleteAfter: Schema.Number,
    })
  ),
  thumbnailChangeId: Schema.optional(Schema.String),
  metadataDescription: Schema.optional(Schema.String),
  aiTags: Schema.optional(Schema.Array(Schema.String)),
  aiSummary: Schema.optional(Schema.String),
  aiLanguage: Schema.optional(Schema.String),
  aiTranscriptCharCount: Schema.optional(Schema.Number),
  aiTranscriptPreview: Schema.optional(Schema.String),
  aiOcrText: Schema.optional(Schema.String),
  ocrCheckedAt: Schema.optional(Schema.Number),
  documentTextKey: Schema.optional(Schema.String),
  pageArchive: Schema.optional(
    Schema.Struct({
      bytes: Schema.Number,
      sourceUrl: Schema.String,
      source: Schema.Literals(["extension", "server"]),
      storageKey: Schema.String,
      kind: Schema.Literals(["full", "text_only"]),
      capturedAt: Schema.Number,
    })
  ),
  pendingPageSnapshotKey: Schema.optional(Schema.String),
  pendingPageSnapshotAt: Schema.optional(Schema.Number),
  hasHighlights: Schema.optional(Schema.Literal(true)),
  highlightCount: Schema.optional(Schema.Number),
  hasExtractedText: Schema.optional(Schema.Literal(true)),
  extractedTextCharCount: Schema.optional(Schema.Number),
  visualStyles: Schema.optional(Schema.Array(Schema.String)),
  aiBackfillAttempts: Schema.optional(Schema.Number),
  aiPending: Schema.optional(Schema.Literal(true)),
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
  colorHexes: Schema.optional(Schema.Array(Schema.String)),
  colorHues: Schema.optional(Schema.Array(Schema.String)),
  processingStatus: Schema.optional(
    Schema.Struct({
      article: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      metadata: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      archive: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      classify: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      categorize: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      renderables: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
      screenshot: Schema.optional(
        Schema.Struct({
          completedAt: Schema.optional(Schema.Number),
          error: Schema.optional(Schema.String),
          confidence: Schema.optional(Schema.Number),
          startedAt: Schema.optional(Schema.Number),
          status: Schema.Literals([
            "pending",
            "completed",
            "failed",
            "in_progress",
          ]),
        })
      ),
    })
  ),
  processingRev: Schema.optional(Schema.Number),
  onboarding: Schema.optional(Schema.String),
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
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  savedAt: Schema.Number,
});

const cardTextContents = Schema.Struct({
  _id: IdOf("cardTextContents"),
  _creationTime: Schema.Number,
  sourceKey: Schema.optional(Schema.String),
  part: Schema.optional(Schema.Number),
  text: Schema.String,
  kind: Schema.Literals(["document", "article", "transcript"]),
  truncated: Schema.Boolean,
  cardId: IdOf("cards"),
  charCount: Schema.Number,
});

const cardTombstones = Schema.Struct({
  _id: IdOf("cardTombstones"),
  _creationTime: Schema.Number,
  deletedAt: Schema.Number,
  cardId: IdOf("cards"),
});

const devPushLeases = Schema.Struct({
  _id: IdOf("devPushLeases"),
  _creationTime: Schema.Number,
  holderId: Schema.optional(Schema.String),
  holderLabel: Schema.optional(Schema.String),
  lastPush: Schema.optional(
    Schema.Struct({
      label: Schema.String,
      commit: Schema.String,
      at: Schema.Number,
    })
  ),
  name: Schema.String,
  expiresAt: Schema.Number,
});

const exportJobs = Schema.Struct({
  _id: IdOf("exportJobs"),
  _creationTime: Schema.Number,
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

const fileUploadSessions = Schema.Struct({
  _id: IdOf("fileUploadSessions"),
  _creationTime: Schema.Number,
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

const pendingFileCards = Schema.Struct({
  _id: IdOf("pendingFileCards"),
  _creationTime: Schema.Number,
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

const folderCards = Schema.Struct({
  _id: IdOf("folderCards"),
  _creationTime: Schema.Number,
  isDeleted: Schema.optional(Schema.Literal(true)),
  isArchived: Schema.optional(Schema.Literal(true)),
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
  cardId: IdOf("cards"),
  folderId: IdOf("folders"),
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  addedAt: Schema.Number,
});

const folderRuleApplications = Schema.Struct({
  _id: IdOf("folderRuleApplications"),
  _creationTime: Schema.Number,
  filed: Schema.optional(Schema.Literal(true)),
  cardId: IdOf("cards"),
  folderId: IdOf("folders"),
  tagKeys: Schema.Array(Schema.String),
});

const folderRuleRunChanges = Schema.Struct({
  _id: IdOf("folderRuleRunChanges"),
  _creationTime: Schema.Number,
  filed: Schema.optional(Schema.Literal(true)),
  cardId: IdOf("cards"),
  runId: IdOf("folderRuleRuns"),
  addedTags: Schema.Array(Schema.String),
});

const folderRuleRuns = Schema.Struct({
  _id: IdOf("folderRuleRuns"),
  _creationTime: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
  cursor: Schema.optional(Schema.String),
  changedCount: Schema.optional(Schema.Number),
  expiresAt: Schema.Number,
  status: Schema.Literals([
    "done",
    "running",
    "undoing",
    "undone",
    "superseded",
  ]),
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  folderId: IdOf("folders"),
  phase: Schema.Literals(["tag", "file", "undo"]),
  filedCount: Schema.Number,
  taggedCount: Schema.Number,
});

const folders = Schema.Struct({
  _id: IdOf("folders"),
  _creationTime: Schema.Number,
  query: Schema.optional(Schema.String),
  color: Schema.optional(
    Schema.Literals([
      "gray",
      "red",
      "orange",
      "amber",
      "green",
      "teal",
      "blue",
      "violet",
      "pink",
    ])
  ),
  autoTags: Schema.optional(Schema.Array(Schema.String)),
  autoFileQuery: Schema.optional(Schema.String),
  autoFilePaused: Schema.optional(Schema.Literal(true)),
  hasRules: Schema.optional(Schema.Literal(true)),
  ruleRunId: Schema.optional(IdOf("folderRuleRuns")),
  deletingAt: Schema.optional(Schema.Number),
  name: Schema.String,
  updatedAt: Schema.Number,
  kind: Schema.Literals(["manual", "smart"]),
  createdAt: Schema.Number,
  nameKey: Schema.String,
});

const highlights = Schema.Struct({
  _id: IdOf("highlights"),
  _creationTime: Schema.Number,
  prefix: Schema.optional(Schema.String),
  suffix: Schema.optional(Schema.String),
  start: Schema.optional(Schema.Number),
  end: Schema.optional(Schema.Number),
  articleKey: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  unanchored: Schema.optional(Schema.Literal(true)),
  quote: Schema.String,
  source: Schema.Literals(["import", "reader", "api"]),
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  cardId: IdOf("cards"),
});

const importJobItems = Schema.Struct({
  _id: IdOf("importJobItems"),
  _creationTime: Schema.Number,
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

const importJobs = Schema.Struct({
  _id: IdOf("importJobs"),
  _creationTime: Schema.Number,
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

const inboundEmailReceipts = Schema.Struct({
  _id: IdOf("inboundEmailReceipts"),
  _creationTime: Schema.Number,
  pendingAttachments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        cardId: Schema.optional(IdOf("cards")),
        claimToken: Schema.optional(Schema.String),
        claimedAt: Schema.optional(Schema.Number),
        fileKey: Schema.String,
        fileName: Schema.String,
        mimeType: Schema.String,
        state: Schema.Literals(["pending", "done", "unclaimed", "dropped"]),
        index: Schema.Number,
        size: Schema.Number,
      })
    )
  ),
  createdAt: Schema.Number,
  messageKey: Schema.String,
  outcome: Schema.Literals(["saved", "dropped_limit", "dropped_rate", "empty"]),
  cardIds: Schema.Array(IdOf("cards")),
});

const inboundEmailSettings = Schema.Struct({
  _id: IdOf("inboundEmailSettings"),
  _creationTime: Schema.Number,
  lastReceivedAt: Schema.optional(Schema.Number),
  userId: Schema.String,
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  enabled: Schema.Boolean,
});

const linkChecks = Schema.Struct({
  _id: IdOf("linkChecks"),
  _creationTime: Schema.Number,
  outcome: Schema.optional(Schema.Literals(["alive", "dead"])),
  httpStatus: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String),
  checkedAt: Schema.optional(Schema.Number),
  checkingUntil: Schema.optional(Schema.Number),
  sweptAt: Schema.optional(Schema.Number),
  cardId: IdOf("cards"),
});

const linkedPdfs = Schema.Struct({
  _id: IdOf("linkedPdfs"),
  _creationTime: Schema.Number,
  cardId: Schema.optional(IdOf("cards")),
  fileKey: Schema.String,
  status: Schema.Literals(["pending", "failed", "done"]),
  updatedAt: Schema.Number,
  pdfUrl: Schema.String,
  createdAt: Schema.Number,
  claimToken: Schema.String,
  sourceCardId: IdOf("cards"),
});

const linkPasteJobs = Schema.Struct({
  _id: IdOf("linkPasteJobs"),
  _creationTime: Schema.Number,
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

const operationalRetentionStates = Schema.Struct({
  _id: IdOf("operationalRetentionStates"),
  _creationTime: Schema.Number,
  updatedAt: Schema.Number,
  kind: Schema.Literal("idempotency"),
  cursor: Schema.Union([Schema.String, Schema.Null]),
  cutoff: Schema.Number,
});

const searchRelevanceResults = Schema.Struct({
  _id: IdOf("searchRelevanceResults"),
  _creationTime: Schema.Number,
  expiresAt: Schema.Number,
  createdAt: Schema.Number,
  key: Schema.String,
  scores: Schema.Array(
    Schema.Struct({
      cardId: IdOf("cards"),
      score: Schema.Number,
      cardUpdatedAt: Schema.Number,
    })
  ),
});

const semanticSearchResults = Schema.Struct({
  _id: IdOf("semanticSearchResults"),
  _creationTime: Schema.Number,
  status: Schema.optional(Schema.Literal("pending")),
  expiresAt: Schema.Number,
  createdAt: Schema.Number,
  key: Schema.String,
  ranking: Schema.Array(
    Schema.Struct({
      cardId: IdOf("cards"),
      score: Schema.Number,
    })
  ),
});

const sweepCursors = Schema.Struct({
  _id: IdOf("sweepCursors"),
  _creationTime: Schema.Number,
  name: Schema.Literal("vectorLedger"),
  updatedAt: Schema.Number,
  cursor: Schema.Union([Schema.String, Schema.Null]),
});

const tagOperations = Schema.Struct({
  _id: IdOf("tagOperations"),
  _creationTime: Schema.Number,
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

const users = Schema.Struct({
  _id: IdOf("users"),
  _creationTime: Schema.Number,
  identityOrigin: Schema.optional(Schema.Literal("workos")),
  workosUserId: Schema.optional(Schema.String),
  workosDeletedAt: Schema.optional(Schema.Number),
  name: Schema.optional(Schema.String),
  deletionStartedAt: Schema.optional(Schema.Number),
  deletedAt: Schema.optional(Schema.Number),
  teakUserId: Schema.String,
  email: Schema.String,
  emailVerified: Schema.Boolean,
});

const workflowDispatches = Schema.Struct({
  _id: IdOf("workflowDispatches"),
  _creationTime: Schema.Number,
  keys: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
  cardId: Schema.optional(IdOf("cards")),
  rev: Schema.optional(Schema.Number),
  instanceId: Schema.optional(Schema.String),
  params: Schema.optional(
    Schema.Union([
      Schema.Struct({
        archiveOnly: Schema.optional(Schema.Literal(true)),
        articleOnly: Schema.optional(Schema.Literal(true)),
        metadataOnly: Schema.optional(Schema.Literal(true)),
        quick: Schema.optional(Schema.Literal(true)),
        refresh: Schema.optional(Schema.Literal(true)),
        cardId: IdOf("cards"),
        rev: Schema.Number,
      }),
      Schema.Struct({
        userId: Schema.String,
        jobId: IdOf("exportJobs"),
      }),
      Schema.Struct({
        jobId: IdOf("importJobs"),
      }),
      Schema.Struct({
        generation: Schema.Number,
        stateId: IdOf("accountDeletionStates"),
      }),
      Schema.Struct({
        appVersion: Schema.optional(Schema.String),
        distinctId: Schema.optional(Schema.String),
        set: Schema.optional(Schema.Any),
        event: Schema.String,
        properties: Schema.Any,
        timestamp: Schema.String,
        uuid: Schema.String,
      }),
      Schema.Struct({
        args: Schema.Unknown,
        name: Schema.String,
      }),
    ])
  ),
  sentAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  attempts: Schema.optional(Schema.Number),
  reset: Schema.optional(Schema.Literal(true)),
  lastReconciledAt: Schema.optional(Schema.Number),
  kind: Schema.Literals([
    "cardProcessing",
    "export",
    "import",
    "accountDeletion",
    "deleteObjects",
    "analyticsEvent",
    "vaultTask",
  ]),
  createdAt: Schema.Number,
  key: Schema.String,
  state: Schema.Literals(["pending", "failed", "sent", "done"]),
  notBefore: Schema.Number,
});

const workosConsents = Schema.Struct({
  _id: IdOf("workosConsents"),
  _creationTime: Schema.Number,
  revokedAt: Schema.optional(Schema.Number),
  disconnectCompletedAt: Schema.optional(Schema.Number),
  workosUserId: Schema.String,
  firstSeenAt: Schema.Number,
  consentId: Schema.String,
  userId: Schema.String,
  clientId: Schema.String,
  lastSeenAt: Schema.Number,
});

/** Every table's document schema, by table. */
export const TABLES = {
  accountDeletionStates,
  accountStorageObjects,
  apiIdempotencyKeys,
  apiKeyAuthCache,
  appApiSessions,
  cardEmbeddings,
  cardLinks,
  cardSearchDocuments,
  cardSearchTags,
  cards,
  cardTextContents,
  cardTombstones,
  devPushLeases,
  exportJobs,
  fileUploadSessions,
  folderCards,
  folderRuleApplications,
  folderRuleRunChanges,
  folderRuleRuns,
  folders,
  highlights,
  importJobItems,
  importJobs,
  inboundEmailReceipts,
  inboundEmailSettings,
  linkChecks,
  linkedPdfs,
  linkPasteJobs,
  operationalRetentionStates,
  pendingFileCards,
  searchRelevanceResults,
  semanticSearchResults,
  sweepCursors,
  tagOperations,
  users,
  workflowDispatches,
  workosConsents,
} satisfies Record<TableName, Schema.Top>;

/** A schema's type without `readonly`, keeping `unknown` and `any` fields as they are. */
type Writable<T> = unknown extends T
  ? T
  : T extends readonly (infer Item)[]
    ? Writable<Item>[]
    : T extends string | number | boolean | bigint | null | undefined
      ? T
      : { -readonly [K in keyof T]: Writable<T[K]> };

/** Every table's document, as code reads and writes it. */
export type Tables = {
  [T in TableName]: Writable<(typeof TABLES)[T]["Type"]>;
};

/** One document of a table. */
export type Doc<T extends TableName> = Tables[T];

/** A card's link, page and media facts. */
export type CardMetadata = Doc<"cards">["metadata"];

/** A file card's facts about its file. */
export type FileMetadata = Doc<"cards">["fileMetadata"];
