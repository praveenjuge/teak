// Every workflow RPC function the Core Worker calls on teak-api: its kind, arguments and result.
// Frozen from Convex's inferred types when Teak left Convex (Dec 2026); edit by hand from here on.

import type {
  AccountDeletionFailureReason,
  ExportCardRow,
  ExportHighlight,
  PaginationResult,
} from "./appTypes";
import type { Doc, Id } from "./model";

export interface RpcFunctions {
  "accountDeletion:beginAccountDataDeletion": {
    kind: "mutation";
    args: { userId: string };
    returns: null;
  };
  "accountDeletion:removeAccountCardUsage": {
    kind: "mutation";
    args: { userId: string };
    returns: null;
  };
  "accountDeletionActions:runStage": {
    kind: "action";
    args: {
      generation: number;
      stateId: Id<"accountDeletionStates">;
      stage: number;
    };
    returns: boolean;
  };
  "accountDeletionData:ancillaryPage": {
    kind: "mutation";
    args: { generation: number; stateId: Id<"accountDeletionStates"> };
    returns: boolean;
  };
  "accountDeletionData:cancelJobsPage": {
    kind: "mutation";
    args: {
      generation: number;
      stateId: Id<"accountDeletionStates">;
      cursor: string | null;
      table: "exportJobs" | "importJobs";
    };
    returns: { done: boolean; cursor: string; workflowIds: string[] };
  };
  "accountDeletionData:checkpointStorageBatch": {
    kind: "mutation";
    args: {
      kind: "cards" | "imports" | "exports" | "uploads" | "objects";
      generation: number;
      stateId: Id<"accountDeletionStates">;
      count: number;
      fingerprint: string;
      offset: number;
    };
    returns: boolean;
  };
  "accountDeletionData:checkpointWriters": {
    kind: "mutation";
    args: {
      generation: number;
      stateId: Id<"accountDeletionStates">;
      done: boolean;
      table: "exportJobs" | "importJobs";
      previous: string | null;
      next: string;
    };
    returns: null;
  };
  "accountDeletionData:prepareStorageBatch": {
    kind: "mutation";
    args: {
      kind: "cards" | "imports" | "exports" | "uploads" | "objects";
      generation: number;
      stateId: Id<"accountDeletionStates">;
    };
    returns: {
      empty: boolean;
      fingerprint: string;
      offset: number;
      keys: string[];
      aborts: { key: string; uploadId: string }[];
    };
  };
  "accountDeletionJobs:advance": {
    kind: "mutation";
    args: {
      generation: number;
      stateId: Id<"accountDeletionStates">;
      stage: number;
    };
    returns: null;
  };
  "accountDeletionJobs:finalize": {
    kind: "mutation";
    args: { generation: number; stateId: Id<"accountDeletionStates"> };
    returns: boolean;
  };
  "accountDeletionJobs:getState": {
    kind: "query";
    args: { generation: number; stateId: Id<"accountDeletionStates"> };
    returns: Doc<"accountDeletionStates">;
  };
  "accountDeletionJobs:recordFailure": {
    kind: "mutation";
    args: {
      reason?: AccountDeletionFailureReason | undefined;
      generation: number;
      stateId: Id<"accountDeletionStates">;
      stage: number;
    };
    returns: null;
  };
  "ai/backfill:claimAiBackfillCards": {
    kind: "mutation";
    args: {};
    returns: {
      cards: { cardId: Id<"cards">; rev: number }[];
      exhausted: number;
    };
  };
  "ai/backfill:releaseAiBackfillCards": {
    kind: "mutation";
    args: { cardIds: Id<"cards">[] };
    returns: null;
  };
  "ai/mutations:updateCardProcessing": {
    kind: "mutation";
    args: {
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
      metadata?: any;
      metadataStatus?: "pending" | "completed" | "failed" | undefined;
      onlyIfInProgress?: boolean | undefined;
      processingStatus: {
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
      };
      cardId: Id<"cards">;
    };
    returns: boolean;
  };
  "card/articleText:markArticleStage": {
    kind: "mutation";
    args: {
      reason?: "archive_missing" | "extract_error" | undefined;
      status: "completed" | "failed" | "in_progress";
      cardId: Id<"cards">;
    };
    returns: boolean;
  };
  "card/articleText:recordNoArticle": {
    kind: "mutation";
    args: { wordCount?: number | undefined; cardId: Id<"cards"> };
    returns: boolean;
  };
  "card/articleText:saveArticleSummary": {
    kind: "mutation";
    args: { aiSummary: string; cardId: Id<"cards"> };
    returns: boolean;
  };
  "card/articleText:saveArticleText": {
    kind: "mutation";
    args: {
      article: {
        byline?: string;
        imageKeys: string[];
        lang?: string;
        title?: string;
        wordCount: number;
      };
      cardId: Id<"cards">;
      charCount: number;
      searchText: string;
      textKey: string;
      truncated: boolean;
    };
    returns: boolean;
  };
  "card/documentText:saveDocumentText": {
    kind: "mutation";
    args: {
      cardId: Id<"cards">;
      charCount: number;
      key: string;
      text: string;
      truncated: boolean;
    };
    returns: boolean;
  };
  "card/pasteLinks:sweepFinishedLinkPastes": {
    kind: "mutation";
    args: {};
    returns: { deleted: number };
  };
  "card/processingRpc:getCardForProcessing": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: { card: Doc<"cards">; keyPrefix: "" | "dev/" } | null;
  };
  "card/processingRpc:markStagesInProgress": {
    kind: "mutation";
    args: {
      cardId: Id<"cards">;
      stages: (
        | "metadata"
        | "classify"
        | "categorize"
        | "renderables"
        | "screenshot"
      )[];
    };
    returns: boolean;
  };
  "card/trashCleanup:cleanupDeletedCard": {
    kind: "mutation";
    args: { cardId: Id<"cards">; cutoff: number };
    returns: { deleted: boolean };
  };
  "card/trashCleanup:getCardsPendingCleanup": {
    kind: "query";
    args: { cursor: string | null; limit: number; olderThan: number };
    returns: { cards: { _id: Id<"cards"> }[]; cursor: string; done: boolean };
  };
  "dataExport:completeExport": {
    kind: "mutation";
    args: {
      jobId: Id<"exportJobs">;
      artifactKey: string;
      artifactBytes: number;
      cardCount: number;
      filesIncluded: number;
      filesOmitted: number;
    };
    returns: null;
  };
  "dataExport:expireJob": {
    kind: "mutation";
    args: { jobId: Id<"exportJobs"> };
    returns: null;
  };
  "dataExport:failExport": {
    kind: "mutation";
    args: {
      jobId: Id<"exportJobs">;
      failureClass:
        | "canceled"
        | "cap_exceeded"
        | "archive_failed"
        | "storage_failed"
        | "unknown";
    };
    returns: null;
  };
  "dataExport:findExpiredReadyJobs": {
    kind: "query";
    args: { limit: number; nowMs: number };
    returns: { _id: Id<"exportJobs">; artifactKey: string | undefined }[];
  };
  "dataExport:getExportCardsByIds": {
    kind: "query";
    args: { jobId: Id<"exportJobs">; cardIds: Id<"cards">[] };
    returns: ExportCardRow[];
  };
  "dataExport:getExportFolderNames": {
    kind: "query";
    args: { jobId: Id<"exportJobs"> };
    returns: { id: Id<"folders">; name: string }[];
  };
  "dataExport:getExportHighlights": {
    kind: "query";
    args: { jobId: Id<"exportJobs">; cardIds: Id<"cards">[] };
    returns: {
      cards: { cardId: Id<"cards">; highlights: ExportHighlight[] }[];
      read: number;
    };
  };
  "dataExport:getExportSnapshotPage": {
    kind: "query";
    args: { jobId: Id<"exportJobs">; cursor: string | null; numItems: number };
    returns: {
      cursor: string | null;
      isDone: boolean;
      cardIds: Id<"cards">[];
      addedBytes: number;
    };
  };
  "dataExport:isCancelRequested": {
    kind: "query";
    args: { jobId: Id<"exportJobs"> };
    returns: boolean;
  };
  "dataExport:markRunning": {
    kind: "mutation";
    args: { workflowId?: string | undefined; jobId: Id<"exportJobs"> };
    returns:
      | { canceled: boolean; artifactKey?: undefined }
      | { canceled: boolean; artifactKey: string };
  };
  "dataExport:recordExportProgress": {
    kind: "mutation";
    args: {
      stage?: "snapshotting" | "archiving" | undefined;
      processedCount?: number | undefined;
      jobId: Id<"exportJobs">;
    };
    returns: null;
  };
  "dataImport:expireAbandonedUpload": {
    kind: "mutation";
    args: { jobId: Id<"importJobs"> };
    returns: boolean;
  };
  "dataImport:findExpiredUploads": {
    kind: "query";
    args: { limit: number; now: number };
    returns: {
      _id: Id<"importJobs">;
      sourceKey: string;
      uploadId: string | undefined;
    }[];
  };
  "dataImport:finishJob": {
    kind: "mutation";
    args: {
      failureClass?: string | undefined;
      reportKey?: string | undefined;
      status: "completed" | "failed" | "canceled";
      jobId: Id<"importJobs">;
    };
    returns: null;
  };
  "dataImport:getFailureReportRows": {
    kind: "query";
    args: { jobId: Id<"importJobs">; cursor: string | null; limit: number };
    returns: PaginationResult<Doc<"importJobItems">>;
  };
  "dataImport:getWorkflowJob": {
    kind: "query";
    args: { jobId: Id<"importJobs"> };
    returns: {
      stagedItems?:
        | {
            cursor: number | null;
            offset: number;
            part: number;
            pages: number;
            parts: number;
          }
        | undefined;
      fileSize: number;
      cancelRequested: boolean;
      createdCount: number;
      skippedCount: number;
      failedCount: number;
      userKeyPrefix: string;
      sourceEtag?: string | undefined;
      userId: string;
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
      status:
        | "completed"
        | "failed"
        | "canceled"
        | "uploading"
        | "queued"
        | "parsing"
        | "importing";
      sourceKey: string;
    } | null;
  };
  "dataImport:setPhase": {
    kind: "mutation";
    args: {
      status: "parsing" | "importing";
      jobId: Id<"importJobs">;
      phase: string;
    };
    returns: { canceled: boolean };
  };
  "embedding/state:accountEmbeddingsPage": {
    kind: "query";
    args: { userId: string };
    returns: {
      cardId: Id<"cards">;
      rowId: Id<"cardEmbeddings">;
      shard: number | undefined;
    }[];
  };
  "embedding/state:forgetAccountEmbeddings": {
    kind: "mutation";
    args: { rowIds: Id<"cardEmbeddings">[] };
    returns: null;
  };
  "embedding/sweep:sweepVectorLedger": {
    kind: "action";
    args: { pagesPerRun?: number | undefined };
    returns: {
      complete: boolean;
      rows: number;
      staleTombstones: number;
      cardMissing: number;
      failedEmbeds: number;
      lostJobs: number;
    };
  };
  "fileUploads:deleteSession": {
    kind: "mutation";
    args: { sessionId: Id<"fileUploadSessions"> };
    returns: null;
  };
  "fileUploads:findExpiredSessions": {
    kind: "query";
    args: { limit: number; now: number };
    returns: {
      _id: Id<"fileUploadSessions">;
      sourceKey: string;
      status: "completed" | "uploading" | "aborted";
      uploadId: string;
    }[];
  };
  "folder/rules:deleteExpiredFolderRuleRuns": {
    kind: "mutation";
    args: {};
    returns: { done: boolean };
  };
  "import/sourceVersion:bind": {
    kind: "mutation";
    args: { sourceEtag: string; jobId: Id<"importJobs"> };
    returns: string;
  };
  "import/staging:createBatch": {
    kind: "mutation";
    args: {
      jobId: Id<"importJobs">;
      items: {
        url?: string | undefined;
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
        failureCode?: string | undefined;
        highlights?: { note?: string | undefined; quote: string }[] | undefined;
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
        content: string;
        sourceIndex: number;
      }[];
      from: { offset: number; part: number };
      offset: number;
      part: number;
    };
    returns:
      | { limitReached: boolean; failureClass?: undefined; retryAt?: undefined }
      | {
          limitReached: boolean;
          failureClass: "identity_mapping_unavailable";
          retryAt?: undefined;
        }
      | { retryAt: number; limitReached: boolean; failureClass?: undefined };
  };
  "import/staging:recordFailures": {
    kind: "mutation";
    args: {
      jobId: Id<"importJobs">;
      items: {
        url?: string | undefined;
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
        highlights?: { note?: string | undefined; quote: string }[] | undefined;
        importedCreatedAt?: number | undefined;
        importedSavedAt?: number | undefined;
        importedCompletedAt?: number | undefined;
        importedPinPosition?: number | undefined;
        filePath?: string | undefined;
        type:
          | "text"
          | "link"
          | "image"
          | "video"
          | "audio"
          | "document"
          | "palette"
          | "quote";
        content: string;
        failureCode: string;
        sourceIndex: number;
        failureReason: string;
      }[];
    };
    returns: null;
  };
  "import/staging:recordPage": {
    kind: "mutation";
    args: {
      failed: number;
      jobId: Id<"importJobs">;
      cursor: number;
      parts: number;
      skipped: number;
      page: number;
      nextCursor: number | null;
      parsed: number;
    };
    returns: null;
  };
  "inbound/ingest:pruneReceipts": {
    kind: "mutation";
    args: {};
    returns: { deleted: number; hasMore: boolean };
  };
  "linkMetadata:getCardForLinkFetch": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: {
      type:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote";
      url: string | undefined;
      userId: string;
      keyPrefix: "" | "dev/";
      processingStatus:
        | {
            classify: {
              status: "pending" | "completed" | "failed" | "in_progress";
            };
          }
        | undefined;
    } | null;
  };
  "linkMetadata:getCardForScreenshot": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: {
      metadata:
        | {
            linkPreview: {
              status: "success" | "error" | undefined;
              screenshotStorageKey: string | undefined;
            };
          }
        | undefined;
      archiveKey?: string | undefined;
      type:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote";
      url: string | undefined;
      userId: string;
    } | null;
  };
  "linkMetadata:updateCardMetadata": {
    kind: "mutation";
    args: {
      cardId: Id<"cards">;
      linkPreview?: {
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
      };
      refresh?: boolean;
      status: "completed" | "failed";
    };
    returns: boolean | null;
  };
  "linkMetadata:updateCardPreviewImage": {
    kind: "mutation";
    args: {
      cardId: Id<"cards">;
      imageHeight: number;
      imageStorageKey: string;
      imageUpdatedAt: number;
      imageUrl: string;
      imageWidth: number;
    };
    returns: boolean;
  };
  "linkMetadata:updateCardScreenshot": {
    kind: "mutation";
    args: {
      cardId: Id<"cards">;
      screenshotBytes?: number;
      screenshotHeight?: number;
      screenshotStorageKey: string;
      screenshotUpdatedAt: number;
      screenshotWidth?: number;
    };
    returns: null;
  };
  "operationalRetention:startIdempotencyCleanup": {
    kind: "mutation";
    args: {};
    returns: {
      cutoff: number;
      skipped: boolean;
      continueCursor: string | null;
      isDone: boolean;
      deleted: number;
      examined: number;
      eligible: number;
      expiredPending: number;
      continuationScheduled: boolean;
    };
  };
  "publicApiTombstones:pruneExpiredCardTombstones": {
    kind: "mutation";
    args: {};
    returns: { deleted: number; hasMore: boolean };
  };
  "search/relevanceCache:cleanupExpired": {
    kind: "mutation";
    args: {};
    returns: { deleted: number; hasMore: boolean };
  };
  "search/semanticCache:cleanupExpired": {
    kind: "mutation";
    args: {};
    returns: { deleted: number; hasMore: boolean };
  };
  "storage/orphanSweep:listPrefix": {
    kind: "query";
    args: {};
    returns: string;
  };
  "storage/orphanSweep:logOrphanReport": {
    kind: "mutation";
    args: { orphanCount: number; orphanBytes: number; scannedObjects: number };
    returns: null;
  };
  "storage/orphanSweep:pageNonCardReferencedKeys": {
    kind: "query";
    args: {
      source:
        | "imports"
        | "exports"
        | "uploads"
        | "pendingLinkedPdfs"
        | "failedLinkedPdfs";
      cursor: string | null;
      numItems: number;
    };
    returns: { continueCursor: string; isDone: boolean; keys: string[] };
  };
  "storage/orphanSweep:pageSweepCards": {
    kind: "query";
    args: { cursor?: string | undefined; numItems: number };
    returns: {
      continueCursor: string;
      isDone: boolean;
      cards: {
        fileKey?: string | undefined;
        thumbnailKey?: string | undefined;
        scrubKey?: string | undefined;
        workflowArtifactKeys?: string[] | undefined;
        previewKey?: string | undefined;
        article?:
          | {
              textKey?: string | undefined;
              imageKeys?: string[] | undefined;
              status: string;
            }
          | undefined;
        metadata?:
          | {
              linkPreview?:
                | {
                    media?:
                      | {
                          storageKey?: string | undefined;
                          posterStorageKey?: string | undefined;
                        }[]
                      | undefined;
                    imageStorageKey?: string | undefined;
                    screenshotStorageKey?: string | undefined;
                    rawStorageKey?: string | undefined;
                  }
                | undefined;
              linkCategory?: { rawStorageKey?: string | undefined } | undefined;
            }
          | undefined;
        thumbnailOverride?: { storageKey: string } | undefined;
        previousThumbnailOverride?:
          | { override: { storageKey: string } | null }
          | undefined;
        documentTextKey?: string | undefined;
        pageArchive?: { storageKey: string } | undefined;
        pendingPageSnapshotKey?: string | undefined;
      }[];
    };
  };
  "storage/ownership:registerObject": {
    kind: "mutation";
    args: {
      exportJobId?: Id<"exportJobs"> | undefined;
      userId: string;
      key: string;
    };
    returns: boolean;
  };
  "workflowDispatch:complete": {
    kind: "mutation";
    args: {
      error?: string | undefined;
      status: "complete" | "errored";
      instanceId: string;
    };
    returns: null;
  };
  "workflowDispatch:listStale": {
    kind: "query";
    args: { limit?: number | undefined };
    returns: {
      kind:
        | "cardProcessing"
        | "export"
        | "import"
        | "accountDeletion"
        | "deleteObjects"
        | "analyticsEvent";
      instanceId: string;
      workflow:
        | "export"
        | "import"
        | "card-processing"
        | "account-deletion"
        | "maintenance";
    }[];
  };
  "workflowDispatch:markReconciled": {
    kind: "mutation";
    args: { instanceIds: string[] };
    returns: null;
  };
  "workflowDispatch:pruneFinished": {
    kind: "mutation";
    args: {};
    returns: { deleted: number; hasMore: boolean; stuckPending: number };
  };
  "workflows/aiMetadata/mutations:updateCardAI": {
    kind: "mutation";
    args: {
      aiTags?: string[] | undefined;
      aiSummary?: string | undefined;
      aiLanguage?: string | undefined;
      aiOcrText?: string | undefined;
      ocrCheckedAt?: number | undefined;
      visualStyles?: string[] | undefined;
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
      aiTranscript?: string | undefined;
      cardId: Id<"cards">;
    };
    returns: boolean;
  };
  "workflows/aiMetadata/mutations:updateCardColors": {
    kind: "mutation";
    args: {
      colors?:
        | {
            name?: string | undefined;
            rgb?: { r: number; g: number; b: number } | undefined;
            hsl?: { h: number; s: number; l: number } | undefined;
            hex: string;
          }[]
        | undefined;
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/archive/mutations:markPageArchiveStage": {
    kind: "mutation";
    args: {
      source?: "extension" | "server" | undefined;
      httpStatus?: number | undefined;
      reason?:
        | "blocked_url"
        | "too_large"
        | "http_error"
        | "not_html"
        | "unreachable"
        | "archive_error"
        | "page_gone"
        | "site_refused"
        | undefined;
      status: "failed" | "in_progress";
      cardId: Id<"cards">;
    };
    returns: boolean;
  };
  "workflows/steps/archive/mutations:recordPageArchive": {
    kind: "mutation";
    args: {
      durationMs?: number | undefined;
      snapshotKey?: string | undefined;
      archive: {
        bytes: number;
        sourceUrl: string;
        source: "extension" | "server";
        storageKey: string;
        kind: "full" | "text_only";
        capturedAt: number;
      };
      cardId: Id<"cards">;
    };
    returns: boolean;
  };
  "workflows/steps/categorization/mutations:takeArxivSlot": {
    kind: "mutation";
    args: {};
    returns: { retryAfter: number } | null;
  };
  "workflows/steps/categorization/mutations:updateCategorization": {
    kind: "mutation";
    args: {
      previewImage?:
        | {
            imageStorageKey: string;
            imageUpdatedAt: number;
            imageWidth: number;
            imageHeight: number;
          }
        | undefined;
      metadata: any;
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/classificationMutations:recordClassification": {
    kind: "mutation";
    args: {
      type?: string | undefined;
      confidence: number;
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/podcast/mutations:takePodcastTranscriptSlot": {
    kind: "mutation";
    args: { userId: string };
    returns: boolean;
  };
  "workflows/steps/podcast/mutations:trackPodcastAudio": {
    kind: "mutation";
    args: { cardId: Id<"cards">; key: string; stored: boolean };
    returns: boolean;
  };
  "workflows/steps/renderables/mutations:markCardRenderablesFailed": {
    kind: "mutation";
    args: { error: string; cardId: Id<"cards"> };
    returns: null;
  };
  "workflows/steps/renderables/mutations:updateCardFileMetadata": {
    kind: "mutation";
    args: {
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
      width: number;
      height: number;
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/renderables/mutations:updateCardFilePreview": {
    kind: "mutation";
    args: {
      preview: {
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
      };
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/renderables/mutations:updateCardMediaFacts": {
    kind: "mutation";
    args: {
      width?: number | undefined;
      height?: number | undefined;
      duration?: number | undefined;
      waveform?: { grid: number[]; detail: number[] } | undefined;
      cardId: Id<"cards">;
    };
    returns: null;
  };
  "workflows/steps/renderables/mutations:updateCardThumbnail": {
    kind: "mutation";
    args: {
      scrubKey?: string | undefined;
      duration?: number | undefined;
      scrub?:
        | { frames: number; frameWidth: number; frameHeight: number }
        | undefined;
      originalWidth?: number | undefined;
      originalHeight?: number | undefined;
      thumbnailKey: string;
      cardId: Id<"cards">;
    };
    returns: null;
  };
}
