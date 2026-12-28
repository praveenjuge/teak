import { Schema } from "effect";
import { IdOf } from "./ids";

// What a card is made of: the card itself, its long text, its links,
// highlights and PDFs, and what stays of a deleted one.

export const cards = Schema.Struct({
  id: IdOf("cards"),
  creationTime: Schema.Number,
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

export const cardTextContents = Schema.Struct({
  id: IdOf("cardTextContents"),
  creationTime: Schema.Number,
  sourceKey: Schema.optional(Schema.String),
  part: Schema.optional(Schema.Number),
  text: Schema.String,
  kind: Schema.Literals(["document", "article", "transcript"]),
  truncated: Schema.Boolean,
  cardId: IdOf("cards"),
  charCount: Schema.Number,
});

export const cardLinks = Schema.Struct({
  id: IdOf("cardLinks"),
  creationTime: Schema.Number,
  createdAt: Schema.Number,
  fromCardId: IdOf("cards"),
  toCardId: IdOf("cards"),
});

export const highlights = Schema.Struct({
  id: IdOf("highlights"),
  creationTime: Schema.Number,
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

export const linkChecks = Schema.Struct({
  id: IdOf("linkChecks"),
  creationTime: Schema.Number,
  outcome: Schema.optional(Schema.Literals(["alive", "dead"])),
  httpStatus: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String),
  checkedAt: Schema.optional(Schema.Number),
  checkingUntil: Schema.optional(Schema.Number),
  sweptAt: Schema.optional(Schema.Number),
  cardId: IdOf("cards"),
});

export const linkedPdfs = Schema.Struct({
  id: IdOf("linkedPdfs"),
  creationTime: Schema.Number,
  cardId: Schema.optional(IdOf("cards")),
  fileKey: Schema.String,
  status: Schema.Literals(["pending", "failed", "done"]),
  updatedAt: Schema.Number,
  pdfUrl: Schema.String,
  createdAt: Schema.Number,
  claimToken: Schema.String,
  sourceCardId: IdOf("cards"),
});

export const cardTombstones = Schema.Struct({
  id: IdOf("cardTombstones"),
  creationTime: Schema.Number,
  deletedAt: Schema.Number,
  cardId: IdOf("cards"),
});
