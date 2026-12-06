// The documents teak-api stores, by table, as the apps and Workers see them.
// Frozen from Convex's inferred types when Teak left Convex (Dec 2026); edit by hand from here on.

/** A document ID: a string tagged with its table. */
export type Id<T extends TableName> = string & { __tableName: T };

/** One document of a table. */
export type Doc<T extends TableName> = Tables[T];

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
  | "vaultSetups"
  | "cardEmbeddings"
  | "sweepCursors"
  | "semanticSearchResults"
  | "searchRelevanceResults"
  | "folderRuleRuns"
  | "folderRuleApplications"
  | "folderRuleRunChanges"
  | "folderCardCounts"
  | "folderCards"
  | "userTagSummaries"
  | "userTagCounts"
  | "tagCountDeltas"
  | "tagSummaryRefreshes"
  | "tagOperations"
  | "userCardUsage"
  | "userCardUsageShards"
  | "accountStorageObjects"
  | "cardSearchDocuments"
  | "cardTextContents"
  | "inboundEmailSettings"
  | "userPreferences"
  | "inboundEmailReceipts"
  | "cardLinks"
  | "highlights"
  | "linkedPdfs"
  | "linkChecks"
  | "linkPasteJobs"
  | "cardSearchTags"
  | "cardSearchTagSyncStates"
  | "operationalRetentionStates"
  | "apiIdempotencyKeys"
  | "cardTombstones"
  | "apiKeyAuthCache"
  | "importJobItems"
  | "fileUploadSessions";

export interface Tables {
  accountDeletionStates: {
    _id: Id<"accountDeletionStates">;
    _creationTime: number;
    workosUserId?: string | undefined;
    generation?: number | undefined;
    initiationProvider?: "workos" | undefined;
    stage?: number | undefined;
    localConsentCursor?: string | undefined;
    writerTable?: "exportJobs" | "importJobs" | undefined;
    writerCursor?: string | undefined;
    writersPrepared?: boolean | undefined;
    storageProgress?:
      | {
          kind: "cards" | "imports" | "exports" | "uploads" | "objects";
          fingerprint: string;
          offset: number;
        }
      | undefined;
    workflowId?: string | undefined;
    nextAttemptAt?: number | undefined;
    failureCode?: string | undefined;
    userId: string;
    startedAt: number;
  };
  accountStorageObjects: {
    _id: Id<"accountStorageObjects">;
    _creationTime: number;
    exportJobId?: Id<"exportJobs"> | undefined;
    userId: string;
    key: string;
  };
  apiIdempotencyKeys: {
    _id: Id<"apiIdempotencyKeys">;
    _creationTime: number;
    leaseToken?: string | undefined;
    expiresAt: number;
    userId: string;
    updatedAt: number;
    createdAt: number;
    state: "pending" | "completed";
    keyHash: string;
    method: string;
    path: string;
    requestHash: string;
    responseStatus: number;
    responseBody: any;
  };
  apiKeyAuthCache: {
    _id: Id<"apiKeyAuthCache">;
    _creationTime: number;
    userId: string;
    tokenHash: string;
    keyId: string;
    rateLimitKey: string;
    verifiedAt: number;
  };
  appApiSessions: {
    _id: Id<"appApiSessions">;
    _creationTime: number;
    sessionId: string;
    firstSeenAt: number;
  };
  cardEmbeddings: {
    _id: Id<"cardEmbeddings">;
    _creationTime: number;
    attempts?: number | undefined;
    shard?: number | undefined;
    namespace?: string | undefined;
    hash?: string | undefined;
    embeddedAt?: number | undefined;
    dueAt?: number | undefined;
    lastError?: string | undefined;
    pendingVectorDeleteAt?: number | undefined;
    leaseUntil?: number | undefined;
    userId: string;
    cardId: Id<"cards">;
  };
  cardLinks: {
    _id: Id<"cardLinks">;
    _creationTime: number;
    userId: string;
    createdAt: number;
    fromCardId: Id<"cards">;
    toCardId: Id<"cards">;
  };
  cardSearchDocuments: {
    _id: Id<"cardSearchDocuments">;
    _creationTime: number;
    urlHost?: string | undefined;
    isFavorited?: boolean | undefined;
    isDeleted?: boolean | undefined;
    isArchived?: true | undefined;
    isHidden?: true | undefined;
    ocrText?: string | undefined;
    type:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote";
    userId: string;
    cardId: Id<"cards">;
    cardCreatedAt: number;
    cardSavedAt: number;
    searchableText: string;
    sourceUpdatedAt: number;
    cardCreationTime: number;
  };
  cardSearchTagSyncStates: {
    _id: Id<"cardSearchTagSyncStates">;
    _creationTime: number;
    type?:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote"
      | undefined;
    userId?: string | undefined;
    tags?: string[] | undefined;
    isFavorited?: boolean | undefined;
    isDeleted?: boolean | undefined;
    isArchived?: true | undefined;
    aiTags?: string[] | undefined;
    cardCreatedAt?: number | undefined;
    cardSavedAt?: number | undefined;
    sourceUpdatedAt?: number | undefined;
    tagCountsChanged?: boolean | undefined;
    pending: boolean;
    cardId: Id<"cards">;
    generation: number;
    phase: "tags" | "aiTags" | "pruneOld" | "complete";
    offset: number;
    tagGeneration: number;
  };
  cardSearchTags: {
    _id: Id<"cardSearchTags">;
    _creationTime: number;
    label?: string | undefined;
    isFavorited?: boolean | undefined;
    isDeleted?: boolean | undefined;
    isArchived?: true | undefined;
    isCounted?: true | undefined;
    type:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote";
    userId: string;
    cardId: Id<"cards">;
    tag: string;
    cardCreatedAt: number;
    cardSavedAt: number;
    sourceUpdatedAt: number;
    syncGeneration: number;
  };
  cards: {
    _id: Id<"cards">;
    _creationTime: number;
    deletedAt?: number | undefined;
    url?: string | undefined;
    urlHost?: string | undefined;
    urlKey?: string | undefined;
    sourceUrl?: string | undefined;
    sourceTitle?: string | undefined;
    shuffleKey?: number | undefined;
    fileKey?: string | undefined;
    thumbnailKey?: string | undefined;
    scrubKey?: string | undefined;
    workflowArtifactKeys?: string[] | undefined;
    previewKey?: string | undefined;
    tags?: string[] | undefined;
    notes?: string | undefined;
    isFavorited?: boolean | undefined;
    pinPosition?: number | undefined;
    isDeleted?: boolean | undefined;
    isArchived?: true | undefined;
    archivedAt?: number | undefined;
    completedAt?: number | undefined;
    isHidden?: true | undefined;
    folderIds?: Id<"folders">[] | undefined;
    article?:
      | {
          title?: string | undefined;
          byline?: string | undefined;
          lang?: string | undefined;
          truncated?: true | undefined;
          status: "ready";
          wordCount: number;
          textKey: string;
          imageKeys: string[];
          readingMinutes: number;
          extractedAt: number;
        }
      | { status: "none"; extractedAt: number }
      | undefined;
    metadata?:
      | {
          source?: string | undefined;
          linkPreview?:
            | {
                url?: string | undefined;
                source?: string | undefined;
                status?: "success" | "error" | undefined;
                error?:
                  | {
                      type?: string | undefined;
                      message?: string | undefined;
                      details?: any;
                    }
                  | undefined;
                fetchedAt?: number | undefined;
                finalUrl?: string | undefined;
                canonicalUrl?: string | undefined;
                title?: string | undefined;
                description?: string | undefined;
                media?:
                  | {
                      storageKey?: string | undefined;
                      contentType?: string | undefined;
                      width?: number | undefined;
                      height?: number | undefined;
                      posterStorageKey?: string | undefined;
                      posterUpdatedAt?: number | undefined;
                      posterContentType?: string | undefined;
                      posterWidth?: number | undefined;
                      posterHeight?: number | undefined;
                      type: "image" | "video";
                      updatedAt: number;
                    }[]
                  | undefined;
                imageUrl?: string | undefined;
                imageStorageKey?: string | undefined;
                imageUpdatedAt?: number | undefined;
                imageWidth?: number | undefined;
                imageHeight?: number | undefined;
                faviconUrl?: string | undefined;
                siteName?: string | undefined;
                author?: string | undefined;
                publisher?: string | undefined;
                publishedAt?: string | undefined;
                screenshotStorageKey?: string | undefined;
                screenshotUpdatedAt?: number | undefined;
                screenshotWidth?: number | undefined;
                screenshotHeight?: number | undefined;
                screenshotBytes?: number | undefined;
                raw?: any;
                rawStorageKey?: string | undefined;
                rawSha256?: string | undefined;
                categoryHint?:
                  | "book"
                  | "movie"
                  | "tv"
                  | "article"
                  | "news"
                  | "podcast"
                  | "music"
                  | "product"
                  | "recipe"
                  | "course"
                  | "research"
                  | "event"
                  | "software"
                  | "design_portfolio"
                  | "place"
                  | "typeface"
                  | "social_post"
                  | "app"
                  | "game"
                  | "repo"
                  | "other"
                  | undefined;
              }
            | undefined;
          linkCategory?:
            | {
                imageUrl?: string | undefined;
                raw?: any;
                rawStorageKey?: string | undefined;
                rawSha256?: string | undefined;
                confidence?: number | undefined;
                detectedProvider?: string | undefined;
                facts?:
                  | {
                      icon?: string | undefined;
                      label: string;
                      value: string;
                    }[]
                  | undefined;
                price?:
                  | { currency?: string | undefined; amount: number }
                  | undefined;
                pdfUrl?: string | undefined;
                rawHasStructured?: boolean | undefined;
                rawStructuredFetchedAt?: number | undefined;
                sourceUrl: string;
                fetchedAt: number;
                category:
                  | "book"
                  | "movie"
                  | "tv"
                  | "article"
                  | "news"
                  | "podcast"
                  | "music"
                  | "product"
                  | "recipe"
                  | "course"
                  | "research"
                  | "event"
                  | "software"
                  | "design_portfolio"
                  | "place"
                  | "typeface"
                  | "social_post"
                  | "app"
                  | "game"
                  | "repo"
                  | "other";
              }
            | undefined;
        }
      | undefined;
    fileMetadata?:
      | {
          width?: number | undefined;
          height?: number | undefined;
          fileSize?: number | undefined;
          fileName?: string | undefined;
          mimeType?: string | undefined;
          extension?: string | undefined;
          kind?:
            | "text"
            | "image"
            | "audio"
            | "source"
            | "archive"
            | "design"
            | "markdown"
            | "motion"
            | "office"
            | "pdf"
            | "tokens"
            | undefined;
          language?: string | undefined;
          duration?: number | undefined;
          preview?:
            | {
                animated?: boolean | undefined;
                archiveDirectoryCount?: number | undefined;
                archiveFileCount?: number | undefined;
                characterCount?: number | undefined;
                colorVariableCount?: number | undefined;
                compressedBytes?: number | undefined;
                headingCount?: number | undefined;
                inspectedEntryCount?: number | undefined;
                lineCount?: number | undefined;
                slideCount?: number | undefined;
                uncompressedBytes?: number | undefined;
                wordCount?: number | undefined;
              }
            | undefined;
          exif?:
            | {
                exposureTime?: number | undefined;
                fNumber?: number | undefined;
                focalLength?: number | undefined;
                iso?: number | undefined;
                latitude?: number | undefined;
                longitude?: number | undefined;
                make?: string | undefined;
                model?: string | undefined;
                takenAtClock?: number | undefined;
                takenAtOffset?: number | undefined;
              }
            | undefined;
          scrub?:
            | { frames: number; frameWidth: number; frameHeight: number }
            | undefined;
          waveform?: { grid: number[]; detail: number[] } | undefined;
          processing?:
            | {
                generatedAt: number;
                processorVersion: string;
                sourceEtag: string;
                transformVersion: string;
              }
            | undefined;
          recordingTimestamp?: number | undefined;
        }
      | undefined;
    metadataStatus?: "pending" | "completed" | "failed" | undefined;
    metadataTitle?: string | undefined;
    metadataTitleEdited?: boolean | undefined;
    thumbnailOverride?:
      | { storageKey: string; updatedAt: number; width: number; height: number }
      | undefined;
    previousThumbnailOverride?:
      | {
          deletionJobId?: string | undefined;
          override: {
            storageKey: string;
            updatedAt: number;
            width: number;
            height: number;
          } | null;
          changeId: string;
          deleteAfter: number;
        }
      | undefined;
    thumbnailChangeId?: string | undefined;
    metadataDescription?: string | undefined;
    aiTags?: string[] | undefined;
    aiSummary?: string | undefined;
    aiLanguage?: string | undefined;
    aiTranscriptCharCount?: number | undefined;
    aiTranscriptPreview?: string | undefined;
    aiOcrText?: string | undefined;
    ocrCheckedAt?: number | undefined;
    documentTextKey?: string | undefined;
    pageArchive?:
      | {
          bytes: number;
          sourceUrl: string;
          source: "extension" | "server";
          storageKey: string;
          kind: "full" | "text_only";
          capturedAt: number;
        }
      | undefined;
    pendingPageSnapshotKey?: string | undefined;
    pendingPageSnapshotAt?: number | undefined;
    hasHighlights?: true | undefined;
    highlightCount?: number | undefined;
    hasExtractedText?: true | undefined;
    extractedTextCharCount?: number | undefined;
    visualStyles?: string[] | undefined;
    aiBackfillAttempts?: number | undefined;
    aiPending?: true | undefined;
    colors?:
      | {
          name?: string | undefined;
          rgb?: { r: number; g: number; b: number } | undefined;
          hsl?: { h: number; s: number; l: number } | undefined;
          hex: string;
        }[]
      | undefined;
    colorHexes?: string[] | undefined;
    colorHues?: string[] | undefined;
    processingStatus?:
      | {
          article?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          metadata?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          archive?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          classify?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          categorize?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          renderables?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
          screenshot?:
            | {
                completedAt?: number | undefined;
                error?: string | undefined;
                confidence?: number | undefined;
                startedAt?: number | undefined;
                status: "pending" | "completed" | "failed" | "in_progress";
              }
            | undefined;
        }
      | undefined;
    processingRev?: number | undefined;
    onboarding?: string | undefined;
    type:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote";
    userId: string;
    content: string;
    updatedAt: number;
    createdAt: number;
    savedAt: number;
  };
  cardTextContents: {
    _id: Id<"cardTextContents">;
    _creationTime: number;
    sourceKey?: string | undefined;
    part?: number | undefined;
    userId: string;
    text: string;
    kind: "document" | "article" | "transcript";
    truncated: boolean;
    cardId: Id<"cards">;
    charCount: number;
  };
  cardTombstones: {
    _id: Id<"cardTombstones">;
    _creationTime: number;
    deletedAt: number;
    userId: string;
    cardId: Id<"cards">;
  };
  devPushLeases: {
    _id: Id<"devPushLeases">;
    _creationTime: number;
    holderId?: string | undefined;
    holderLabel?: string | undefined;
    lastPush?: { label: string; commit: string; at: number } | undefined;
    name: string;
    expiresAt: number;
  };
  exportJobs: {
    _id: Id<"exportJobs">;
    _creationTime: number;
    expiresAt?: number | undefined;
    completedAt?: number | undefined;
    startedAt?: number | undefined;
    stage?: "snapshotting" | "archiving" | undefined;
    workflowId?: string | undefined;
    cancelRequested?: boolean | undefined;
    artifactKey?: string | undefined;
    artifactBytes?: number | undefined;
    cardCount?: number | undefined;
    filesIncluded?: number | undefined;
    filesOmitted?: number | undefined;
    processedCount?: number | undefined;
    failureClass?:
      | "canceled"
      | "cap_exceeded"
      | "archive_failed"
      | "storage_failed"
      | "unknown"
      | undefined;
    quotaCountedAt?: number | undefined;
    userId: string;
    status: "pending" | "failed" | "ready" | "running" | "canceled" | "expired";
    updatedAt: number;
    createdAt: number;
  };
  fileUploadSessions: {
    _id: Id<"fileUploadSessions">;
    _creationTime: number;
    teakUserId?: string | undefined;
    identityKey?: string | undefined;
    completedEtag?: string | undefined;
    completedSize?: number | undefined;
    expiresAt: number;
    userId: string;
    status: "completed" | "uploading" | "aborted";
    updatedAt: number;
    fileSize: number;
    fileName: string;
    createdAt: number;
    sourceKey: string;
    fileLastModified: number;
    uploadId: string;
    parts: { size: number; partNumber: number; etag: string }[];
    fileType: string;
    partSize: number;
  };
  folderCardCounts: {
    _id: Id<"folderCardCounts">;
    _creationTime: number;
    userId: string;
    shard: number;
    folderId: Id<"folders">;
    count: number;
  };
  folderCards: {
    _id: Id<"folderCards">;
    _creationTime: number;
    isDeleted?: true | undefined;
    isArchived?: true | undefined;
    type:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote";
    userId: string;
    cardId: Id<"cards">;
    folderId: Id<"folders">;
    cardCreatedAt: number;
    cardSavedAt: number;
    addedAt: number;
  };
  folderRuleApplications: {
    _id: Id<"folderRuleApplications">;
    _creationTime: number;
    filed?: true | undefined;
    userId: string;
    cardId: Id<"cards">;
    folderId: Id<"folders">;
    tagKeys: string[];
  };
  folderRuleRunChanges: {
    _id: Id<"folderRuleRunChanges">;
    _creationTime: number;
    filed?: true | undefined;
    userId: string;
    cardId: Id<"cards">;
    runId: Id<"folderRuleRuns">;
    addedTags: string[];
  };
  folderRuleRuns: {
    _id: Id<"folderRuleRuns">;
    _creationTime: number;
    completedAt?: number | undefined;
    cursor?: string | undefined;
    changedCount?: number | undefined;
    expiresAt: number;
    userId: string;
    status: "done" | "running" | "undoing" | "undone" | "superseded";
    updatedAt: number;
    createdAt: number;
    folderId: Id<"folders">;
    phase: "tag" | "file" | "undo";
    filedCount: number;
    taggedCount: number;
  };
  folders: {
    _id: Id<"folders">;
    _creationTime: number;
    query?: string | undefined;
    color?:
      | "gray"
      | "red"
      | "orange"
      | "amber"
      | "green"
      | "teal"
      | "blue"
      | "violet"
      | "pink"
      | undefined;
    autoTags?: string[] | undefined;
    autoFileQuery?: string | undefined;
    autoFilePaused?: true | undefined;
    hasRules?: true | undefined;
    ruleRunId?: Id<"folderRuleRuns"> | undefined;
    deletingAt?: number | undefined;
    name: string;
    userId: string;
    updatedAt: number;
    kind: "manual" | "smart";
    createdAt: number;
    nameKey: string;
  };
  highlights: {
    _id: Id<"highlights">;
    _creationTime: number;
    prefix?: string | undefined;
    suffix?: string | undefined;
    start?: number | undefined;
    end?: number | undefined;
    articleKey?: string | undefined;
    note?: string | undefined;
    unanchored?: true | undefined;
    userId: string;
    quote: string;
    source: "import" | "reader" | "api";
    updatedAt: number;
    createdAt: number;
    cardId: Id<"cards">;
  };
  importJobItems: {
    _id: Id<"importJobItems">;
    _creationTime: number;
    url?: string | undefined;
    urlKey?: string | undefined;
    tags?: string[] | undefined;
    notes?: string | undefined;
    isFavorited?: boolean | undefined;
    isArchived?: boolean | undefined;
    folders?: string[] | undefined;
    width?: number | undefined;
    height?: number | undefined;
    fileSize?: number | undefined;
    fileName?: string | undefined;
    mimeType?: string | undefined;
    duration?: number | undefined;
    metadataTitle?: string | undefined;
    colors?:
      | {
          name?: string | undefined;
          rgb?: { r: number; g: number; b: number } | undefined;
          hsl?: { h: number; s: number; l: number } | undefined;
          hex: string;
        }[]
      | undefined;
    cardId?: Id<"cards"> | undefined;
    failureCode?: string | undefined;
    importedCreatedAt?: number | undefined;
    importedSavedAt?: number | undefined;
    importedCompletedAt?: number | undefined;
    importedPinPosition?: number | undefined;
    filePath?: string | undefined;
    extractedFileKey?: string | undefined;
    failureReason?: string | undefined;
    type:
      | "text"
      | "link"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "palette"
      | "quote";
    userId: string;
    content: string;
    status: "pending" | "failed" | "created" | "skipped";
    updatedAt: number;
    createdAt: number;
    jobId: Id<"importJobs">;
    sourceIndex: number;
  };
  importJobs: {
    _id: Id<"importJobs">;
    _creationTime: number;
    completedAt?: number | undefined;
    sourceEtag?: string | undefined;
    startedAt?: number | undefined;
    workflowId?: string | undefined;
    cancelRequested?: boolean | undefined;
    failureClass?: string | undefined;
    uploadId?: string | undefined;
    uploadExpiresAt?: number | undefined;
    uploadedParts?:
      | { size: number; partNumber: number; etag: string }[]
      | undefined;
    completionClaim?: { expiresAt: number; token: string } | undefined;
    reportKey?: string | undefined;
    stagedItems?:
      | {
          cursor: number | null;
          offset: number;
          part: number;
          pages: number;
          parts: number;
        }
      | undefined;
    userId: string;
    status:
      | "completed"
      | "failed"
      | "canceled"
      | "uploading"
      | "queued"
      | "parsing"
      | "importing";
    updatedAt: number;
    fileSize: number;
    fileName: string;
    createdAt: number;
    phase: string;
    sourceKey: string;
    processedCount: number;
    mode:
      | "archive"
      | "bookmarks"
      | "pocket"
      | "raindrop"
      | "instapaper"
      | "readwise"
      | "omnivore"
      | "linkwarden"
      | "mymind"
      | "csv"
      | "links";
    fileLastModified: number;
    parsedCount: number;
    createdCount: number;
    skippedCount: number;
    failedCount: number;
  };
  inboundEmailReceipts: {
    _id: Id<"inboundEmailReceipts">;
    _creationTime: number;
    pendingAttachments?:
      | {
          cardId?: Id<"cards"> | undefined;
          claimToken?: string | undefined;
          claimedAt?: number | undefined;
          fileKey: string;
          fileName: string;
          mimeType: string;
          state: "pending" | "done" | "unclaimed" | "dropped";
          index: number;
          size: number;
        }[]
      | undefined;
    userId: string;
    createdAt: number;
    messageKey: string;
    outcome: "saved" | "dropped_limit" | "dropped_rate" | "empty";
    cardIds: Id<"cards">[];
  };
  inboundEmailSettings: {
    _id: Id<"inboundEmailSettings">;
    _creationTime: number;
    lastReceivedAt?: number | undefined;
    userId: string;
    updatedAt: number;
    createdAt: number;
    enabled: boolean;
  };
  linkChecks: {
    _id: Id<"linkChecks">;
    _creationTime: number;
    outcome?: "alive" | "dead" | undefined;
    httpStatus?: number | undefined;
    reason?: string | undefined;
    checkedAt?: number | undefined;
    checkingUntil?: number | undefined;
    userId: string;
    cardId: Id<"cards">;
  };
  linkedPdfs: {
    _id: Id<"linkedPdfs">;
    _creationTime: number;
    cardId?: Id<"cards"> | undefined;
    userId: string;
    fileKey: string;
    status: "pending" | "failed" | "done";
    updatedAt: number;
    pdfUrl: string;
    createdAt: number;
    claimToken: string;
    sourceCardId: Id<"cards">;
  };
  linkPasteJobs: {
    _id: Id<"linkPasteJobs">;
    _creationTime: number;
    finishedAt?: number | undefined;
    userId: string;
    status: "failed" | "done" | "running" | "stopped_at_limit";
    updatedAt: number;
    failed: number;
    createdAt: number;
    attempts: number;
    total: number;
    urls: string[];
    omittedOverLimit: number;
    omittedRepeats: number;
    omittedUnsafe: number;
    nextIndex: number;
    created: number;
    resaved: number;
  };
  operationalRetentionStates: {
    _id: Id<"operationalRetentionStates">;
    _creationTime: number;
    updatedAt: number;
    kind: "idempotency";
    cursor: string | null;
    cutoff: number;
  };
  searchRelevanceResults: {
    _id: Id<"searchRelevanceResults">;
    _creationTime: number;
    expiresAt: number;
    userId: string;
    createdAt: number;
    key: string;
    scores: { cardId: Id<"cards">; score: number; cardUpdatedAt: number }[];
  };
  semanticSearchResults: {
    _id: Id<"semanticSearchResults">;
    _creationTime: number;
    status?: "pending" | undefined;
    expiresAt: number;
    userId: string;
    createdAt: number;
    key: string;
    ranking: { cardId: Id<"cards">; score: number }[];
  };
  sweepCursors: {
    _id: Id<"sweepCursors">;
    _creationTime: number;
    name: "vectorLedger";
    updatedAt: number;
    cursor: string | null;
  };
  tagCountDeltas: {
    _id: Id<"tagCountDeltas">;
    _creationTime: number;
    label?: string | undefined;
    labelAt?: number | undefined;
    userId: string;
    tag: string;
    delta: number;
  };
  tagOperations: {
    _id: Id<"tagOperations">;
    _creationTime: number;
    completedAt?: number | undefined;
    error?: string | undefined;
    cursor?: string | undefined;
    to?: string | undefined;
    pass?: number | undefined;
    passChanged?: number | undefined;
    syncWaits?: number | undefined;
    userId: string;
    status: "completed" | "failed" | "running";
    updatedAt: number;
    kind: "rename" | "merge" | "delete";
    createdAt: number;
    from: string;
    total: number;
    processed: number;
    changed: number;
  };
  tagSummaryRefreshes: {
    _id: Id<"tagSummaryRefreshes">;
    _creationTime: number;
    userId: string;
    dueAt: number;
  };
  userCardUsage: {
    _id: Id<"userCardUsage">;
    _creationTime: number;
    isCountExact?: boolean | undefined;
    shardVersion?: number | undefined;
    shardedAt?: number | undefined;
    userId: string;
    updatedAt: number;
    activeCardCount: number;
    isSaturated: boolean;
  };
  userCardUsageShards: {
    _id: Id<"userCardUsageShards">;
    _creationTime: number;
    userId: string;
    updatedAt: number;
    shard: number;
    activeCardCount: number;
  };
  userPreferences: {
    _id: Id<"userPreferences">;
    _creationTime: number;
    userId: string;
    updatedAt: number;
    locale: string;
  };
  users: {
    _id: Id<"users">;
    _creationTime: number;
    identityOrigin?: "workos" | undefined;
    workosUserId?: string | undefined;
    workosDeletedAt?: number | undefined;
    name?: string | undefined;
    deletionStartedAt?: number | undefined;
    deletedAt?: number | undefined;
    movedToCloudflareAt?: number | undefined;
    teakUserId: string;
    email: string;
    emailVerified: boolean;
  };
  userTagCounts: {
    _id: Id<"userTagCounts">;
    _creationTime: number;
    label?: string | undefined;
    labelAt?: number | undefined;
    userId: string;
    tag: string;
    count: number;
  };
  userTagSummaries: {
    _id: Id<"userTagSummaries">;
    _creationTime: number;
    refreshingSince?: number | undefined;
    userId: string;
    items: { label?: string | undefined; name: string; count: number }[];
    isComplete: boolean;
    computedAt: number;
  };
  vaultSetups: {
    _id: Id<"vaultSetups">;
    _creationTime: number;
    userId: string;
    startedAt: number;
  };
  workflowDispatches: {
    _id: Id<"workflowDispatches">;
    _creationTime: number;
    keys?: string[] | undefined;
    error?: string | undefined;
    cardId?: Id<"cards"> | undefined;
    rev?: number | undefined;
    instanceId?: string | undefined;
    params?:
      | {
          archiveOnly?: true | undefined;
          articleOnly?: true | undefined;
          metadataOnly?: true | undefined;
          refresh?: true | undefined;
          cardId: Id<"cards">;
          rev: number;
        }
      | { userId: string; jobId: Id<"exportJobs"> }
      | { jobId: Id<"importJobs"> }
      | { generation: number; stateId: Id<"accountDeletionStates"> }
      | {
          appVersion?: string | undefined;
          distinctId?: string | undefined;
          set?: any;
          event: string;
          properties: any;
          timestamp: string;
          uuid: string;
        }
      | { args: unknown; name: string }
      | undefined;
    sentAt?: number | undefined;
    finishedAt?: number | undefined;
    attempts?: number | undefined;
    reset?: true | undefined;
    lastReconciledAt?: number | undefined;
    kind:
      | "cardProcessing"
      | "export"
      | "import"
      | "accountDeletion"
      | "deleteObjects"
      | "analyticsEvent"
      | "vaultTask";
    createdAt: number;
    key: string;
    state: "pending" | "failed" | "sent" | "done";
    notBefore: number;
  };
  workosConsents: {
    _id: Id<"workosConsents">;
    _creationTime: number;
    revokedAt?: number | undefined;
    disconnectCompletedAt?: number | undefined;
    workosUserId: string;
    firstSeenAt: number;
    consentId: string;
    userId: string;
    clientId: string;
    lastSeenAt: number;
  };
}
