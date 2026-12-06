// Every app API function: its kind, arguments and result.
// Frozen from Convex's inferred types when Teak left Convex (Dec 2026); edit by hand from here on.

import type {
  BulkCardActionResult,
  CardWithUrls,
  ConnectionPage,
  CreateCardOutcome,
  FolderRuleRunSummary,
  PublicAuthMode,
  RelevanceOutcome,
  SavedLinkedPdf,
  SemanticOutcome,
  SessionPage,
  SessionResponse,
  TagOperationSummary,
} from "./appTypes";
import type { Doc, Id } from "./model";
import type { SubscriptionStatus } from "./polarPlans";

export interface AppFunctions {
  "accountDeletion:deleteMyAccount": {
    kind: "mutation";
    args: {};
    returns: null;
  };
  "apiKeys:createUserApiKey": {
    kind: "mutation";
    args: { name?: string | undefined };
    returns: {
      id: string;
      name: string;
      keyPrefix: string;
      key: string;
      access: "full_access";
      source: "component";
      status: "active";
      createdAt: number;
    };
  };
  "apiKeys:listUserApiKeys": {
    kind: "query";
    args: {};
    returns: {
      id: string;
      name: string;
      keyPrefix: string;
      maskedKey: string;
      access: "full_access";
      status: "expired" | "active" | "disabled" | "rotating" | "exhausted";
      createdAt: number;
      updatedAt: number;
      lastUsedAt: number | undefined;
    }[];
  };
  "apiKeys:revokeAllUserApiKeys": {
    kind: "mutation";
    args: {};
    returns: { hasMore: boolean; revokedCount: number };
  };
  "apiKeys:revokeUserApiKey": {
    kind: "mutation";
    args: { keyId: string };
    returns: null;
  };
  "apiKeys:rotateUserApiKey": {
    kind: "mutation";
    args: { keyId: string };
    returns: {
      id: string;
      name: string;
      keyPrefix: string;
      key: string;
      access: "full_access";
      source: "component";
      status: "active";
      createdAt: number;
    };
  };
  "auth:getAuthMode": {
    kind: "query";
    args: {};
    returns: PublicAuthMode;
  };
  "auth:getAuthUser": {
    kind: "query";
    args: {};
    returns: {
      _id: string;
      email: string;
      emailVerified: boolean;
      name?: string | null;
      image?: string | null;
    } | null;
  };
  "auth:getCardCreationStatus": {
    kind: "query";
    args: {};
    returns: { hasPremium: boolean; canCreateCard: boolean } | null;
  };
  "auth:getCurrentUser": {
    kind: "query";
    args: {};
    returns: {
      hasPremium: boolean;
      cardCount: number;
      canCreateCard: boolean;
      _id: string;
      email: string;
      emailVerified: boolean;
      name?: string | null;
      image?: string | null;
    } | null;
  };
  "billing:createCheckoutLink": {
    kind: "action";
    args: { productId: string };
    returns: string;
  };
  "billing:createCustomerPortal": {
    kind: "action";
    args: {};
    returns: string;
  };
  "billing:getBillingStatus": {
    kind: "query";
    args: {};
    returns: { enabled: boolean };
  };
  "billing:getSubscriptionStatus": {
    kind: "query";
    args: {};
    returns: SubscriptionStatus | null;
  };
  "card/linkCheck:checkCardLinkForOpen": {
    kind: "action";
    args: { cardId: string };
    returns:
      | { target: "unavailable" }
      | {
          outcome?:
            | "alive"
            | "dead"
            | "unsure"
            | "cached_alive"
            | "cached_dead"
            | undefined;
          reason?: string | undefined;
          url: string;
          target: "original";
        }
      | {
          reason?: string | undefined;
          archiveUrl?: string | undefined;
          sourceHost?: string | undefined;
          url: string;
          kind: "full" | "text_only";
          capturedAt: number;
          outcome: "alive" | "dead" | "unsure" | "cached_alive" | "cached_dead";
          target: "archive";
        };
  };
  "card/linkCheck:getLinkCheck": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: { checkedAt: number; outcome: "dead" } | null;
  };
  "card/pasteLinks:getLinkPaste": {
    kind: "query";
    args: { jobId: Id<"linkPasteJobs"> };
    returns: {
      status: "failed" | "done" | "running" | "stopped_at_limit";
      total: number;
      processed: number;
      created: number;
      resaved: number;
      failed: number;
      omittedOverLimit: number;
      omittedRepeats: number;
    } | null;
  };
  "card/pasteLinks:startLinkPaste": {
    kind: "mutation";
    args: { urls: string[] };
    returns: { jobId: Id<"linkPasteJobs"> };
  };
  "card/saveLinkedPdf:saveLinkedPdf": {
    kind: "action";
    args: { cardId: Id<"cards"> };
    returns: SavedLinkedPdf;
  };
  "card/thumbnailOverride:createThumbnailUploadUrl": {
    kind: "mutation";
    args: { fileSize: number; mimeType: string; cardId: Id<"cards"> };
    returns: {
      expiresIn: number;
      fileKey: string;
      maxFileSize: number;
      method: "PUT";
      uploadUrl: string;
    };
  };
  "card/thumbnailOverride:resetLinkThumbnail": {
    kind: "mutation";
    args: { cardId: Id<"cards"> };
    returns: { changeId: string | null; undoUntil: number | null };
  };
  "card/thumbnailOverride:setLinkThumbnail": {
    kind: "action";
    args: { fileKey: string; cardId: Id<"cards"> };
    returns: { changeId: string; undoUntil: number };
  };
  "card/thumbnailOverride:undoThumbnailChange": {
    kind: "mutation";
    args: { changeId: string; cardId: Id<"cards"> };
    returns:
      | { status: "restored" }
      | { status: "expired"; code: "UNDO_EXPIRED" };
  };
  "card/vaultSetup:getVaultSetup": {
    kind: "query";
    args: {};
    returns: { startedAt: number; status: "running" } | null;
  };
  "cards:bulkUpdateCards": {
    kind: "mutation";
    args: {
      tags?: string[] | undefined;
      folderId?: Id<"folders"> | undefined;
      fromFolderId?: Id<"folders"> | undefined;
      action:
        | "archive"
        | "delete"
        | "restore"
        | "favorite"
        | "unfavorite"
        | "unarchive"
        | "addTags"
        | "removeTags"
        | "addToFolder"
        | "removeFromFolder"
        | "moveToFolder";
      cardIds: Id<"cards">[];
    };
    returns: BulkCardActionResult;
  };
  "cards:createCard": {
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
      url?: string | undefined;
      fileKey?: string | undefined;
      thumbnailKey?: string | undefined;
      tags?: string[] | undefined;
      notes?: string | undefined;
      source?: "web" | "apple" | "android" | "share_intent" | undefined;
      metadata?: any;
      colors?:
        | {
            name?: string | undefined;
            rgb?: { r: number; g: number; b: number } | undefined;
            hsl?: { h: number; s: number; l: number } | undefined;
            hex: string;
          }[]
        | undefined;
      content: string;
    };
    returns: string & { __tableName: "cards" };
  };
  "cards:createCardWithOutcome": {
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
      url?: string | undefined;
      fileKey?: string | undefined;
      thumbnailKey?: string | undefined;
      tags?: string[] | undefined;
      notes?: string | undefined;
      source?: "web" | "apple" | "android" | "share_intent" | undefined;
      metadata?: any;
      colors?:
        | {
            name?: string | undefined;
            rgb?: { r: number; g: number; b: number } | undefined;
            hsl?: { h: number; s: number; l: number } | undefined;
            hex: string;
          }[]
        | undefined;
      trashedDuplicate?: "report" | "restore" | undefined;
      content: string;
    };
    returns: CreateCardOutcome;
  };
  "cards:emptyTrash": {
    kind: "mutation";
    args: {};
    returns: { count: number; more: boolean };
  };
  "cards:finalizeUploadedCard": {
    kind: "action";
    args: {
      content?: string | undefined;
      tags?: string[] | undefined;
      notes?: string | null | undefined;
      source?: "web" | "apple" | "android" | "share_intent" | undefined;
      fileSize?: number | undefined;
      fileType?: string | undefined;
      cardType?:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote"
        | undefined;
      additionalMetadata?: any;
      fileEtag?: string | undefined;
      fileKey: string;
      fileName: string;
    };
    returns:
      | { success: true; cardId: Id<"cards"> }
      | { success: boolean; error: string; errorCode?: undefined }
      | {
          success: boolean;
          errorCode: string | undefined;
          error: string | undefined;
        };
  };
  "cards:findDuplicateCard": {
    kind: "query";
    args: { url: string };
    returns: CardWithUrls | null;
  };
  "cards:getCard": {
    kind: "query";
    args: { id: Id<"cards"> };
    returns: CardWithUrls | null;
  };
  "cards:getCardBacklinks": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: {
      backlinks: {
        id: Id<"cards">;
        type:
          | "text"
          | "link"
          | "image"
          | "video"
          | "audio"
          | "document"
          | "palette"
          | "quote";
        title: string;
      }[];
      hasMore: boolean;
    };
  };
  "cards:getCardByUrlId": {
    kind: "query";
    args: { id: string };
    returns: CardWithUrls | null;
  };
  "cards:getCardLinkTargets": {
    kind: "query";
    args: { cardIds: string[] };
    returns: {
      id: string;
      type:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote"
        | null;
      title: string | null;
      missing: boolean;
    }[];
  };
  "cards:getCards": {
    kind: "query";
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
      limit?: number | undefined;
      favoritesOnly?: boolean | undefined;
    };
    returns: CardWithUrls[];
  };
  "cards:getFileDownloadUrl": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: string | null;
  };
  "cards:getPinnedCards": {
    kind: "query";
    args: {};
    returns: CardWithUrls[];
  };
  "cards:listTopSites": {
    kind: "query";
    args: { limit?: number | undefined };
    returns: { host: string; label: string; count: number }[];
  };
  "cards:permanentDeleteCard": {
    kind: "mutation";
    args: { id: Id<"cards"> };
    returns: null;
  };
  "cards:refreshCardMediaUrl": {
    kind: "action";
    args: {
      rendition?: "grid" | "detail" | "tiny" | "compact" | undefined;
      cardId: Id<"cards">;
      key: string;
    };
    returns: { url: string };
  };
  "cards:reorderPinnedCards": {
    kind: "mutation";
    args: { cardIds: Id<"cards">[] };
    returns: null;
  };
  "cards:reprocessCard": {
    kind: "mutation";
    args: { cardId: Id<"cards"> };
    returns:
      | { cardId: Id<"cards">; requestedAt: number; status: "queued" }
      | {
          retryAt?: number | undefined;
          status: "refused";
          code: string;
          message: string;
        };
  };
  "cards:searchCardLinkSuggestions": {
    kind: "query";
    args: { excludeCardId?: string | undefined; query: string };
    returns: {
      id: Id<"cards">;
      type:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote";
      title: string;
    }[];
  };
  "cards:searchCards": {
    kind: "query";
    args: {
      sort?: "newest" | "oldest" | undefined;
      types?:
        | (
            | "text"
            | "link"
            | "image"
            | "video"
            | "audio"
            | "document"
            | "palette"
            | "quote"
          )[]
        | undefined;
      limit?: number | undefined;
      favoritesOnly?: boolean | undefined;
      searchQuery?: string | undefined;
      showTrashOnly?: boolean | undefined;
      showArchivedOnly?: boolean | undefined;
      styleFilters?: string[] | undefined;
      hueFilters?: string[] | undefined;
      hexFilters?: string[] | undefined;
      createdAtRange?: { start: number; end: number } | undefined;
    };
    returns: CardWithUrls[];
  };
  "cards:searchCardsPaginated": {
    kind: "query";
    args: {
      sort?: "shuffle" | "relevance" | "newest" | "oldest" | undefined;
      folderId?: Id<"folders"> | undefined;
      tag?: string | undefined;
      mode?: "semantic" | "hybrid" | "keyword" | undefined;
      types?:
        | (
            | "text"
            | "link"
            | "image"
            | "video"
            | "audio"
            | "document"
            | "palette"
            | "quote"
          )[]
        | undefined;
      retryKey?: string | undefined;
      favoritesOnly?: boolean | undefined;
      searchQuery?: string | undefined;
      showTrashOnly?: boolean | undefined;
      showArchivedOnly?: boolean | undefined;
      styleFilters?: string[] | undefined;
      hueFilters?: string[] | undefined;
      hexFilters?: string[] | undefined;
      createdAtRange?: { start: number; end: number } | undefined;
      shuffleSeed?: number | undefined;
      folderQuery?: string | undefined;
      useRelevanceScores?: boolean | undefined;
      excludePinned?: boolean | undefined;
      paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
      };
    };
    returns: {
      page: CardWithUrls[];
      isDone: boolean;
      continueCursor: string | null;
    };
  };
  "cards:searchMobileCardSummariesPaginated": {
    kind: "query";
    args: {
      sort?: "shuffle" | "relevance" | "newest" | "oldest" | undefined;
      folderId?: Id<"folders"> | undefined;
      tag?: string | undefined;
      mode?: "semantic" | "hybrid" | "keyword" | undefined;
      types?:
        | (
            | "text"
            | "link"
            | "image"
            | "video"
            | "audio"
            | "document"
            | "palette"
            | "quote"
          )[]
        | undefined;
      retryKey?: string | undefined;
      favoritesOnly?: boolean | undefined;
      searchQuery?: string | undefined;
      showTrashOnly?: boolean | undefined;
      showArchivedOnly?: boolean | undefined;
      styleFilters?: string[] | undefined;
      hueFilters?: string[] | undefined;
      hexFilters?: string[] | undefined;
      createdAtRange?: { start: number; end: number } | undefined;
      shuffleSeed?: number | undefined;
      folderQuery?: string | undefined;
      useRelevanceScores?: boolean | undefined;
      excludePinned?: boolean | undefined;
      paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
      };
    };
    returns: {
      page: {
        _creationTime: number;
        _id: Id<"cards">;
        aspectRatio: number | undefined;
        colors: string[] | undefined;
        compactUrl: string | undefined;
        completedAt: number | undefined;
        fileName: string | undefined;
        hasThumbnailOverride: true | undefined;
        isArchived: true | undefined;
        isFavorited: true | undefined;
        isProcessing: true | undefined;
        linkCategory:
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
        linkPrice:
          | { currency?: string | undefined; amount: number }
          | undefined;
        linkPreviewImageUrl: string | undefined;
        placeholderUrl: string | undefined;
        previewText: string | undefined;
        screenshotUrl: string | undefined;
        thumbnailUrl: string | undefined;
        title: string;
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
      }[];
      isDone: boolean;
      continueCursor: string | null;
    };
  };
  "cards:setCardPinned": {
    kind: "mutation";
    args: { cardId: Id<"cards">; pinned: boolean };
    returns: null;
  };
  "cards:similarAnchorSummary": {
    kind: "query";
    args: { cardId: string };
    returns:
      | { status: "unavailable"; title?: undefined }
      | { status: "pending" | "ok"; title: string };
  };
  "cards:trashCount": {
    kind: "query";
    args: {};
    returns: { count: number; more: boolean };
  };
  "cards:updateCardField": {
    kind: "mutation";
    args: {
      value?: any;
      tagToRemove?: string | undefined;
      cardId: Id<"cards">;
      field:
        | "content"
        | "url"
        | "tags"
        | "notes"
        | "isFavorited"
        | "archive"
        | "metadataTitle"
        | "aiSummary"
        | "done"
        | "undone"
        | "delete"
        | "restore"
        | "unarchive"
        | "removeAiTag"
        | "addColor"
        | "removeColor";
    };
    returns: null;
  };
  "cards:uploadAndCreateCard": {
    kind: "mutation";
    args: {
      content?: string | undefined;
      cardType?:
        | "text"
        | "link"
        | "image"
        | "video"
        | "audio"
        | "document"
        | "palette"
        | "quote"
        | undefined;
      additionalMetadata?: any;
      fileSize: number;
      fileName: string;
      fileType: string;
    };
    returns:
      | {
          success: boolean;
          error: string;
          uploadKey?: undefined;
          uploadUrl?: undefined;
          cardId?: undefined;
          errorCode?: undefined;
        }
      | {
          success: boolean;
          uploadKey: string;
          uploadUrl: string;
          cardId: undefined;
          error?: undefined;
          errorCode?: undefined;
        }
      | {
          success: boolean;
          errorCode: string;
          error: string | undefined;
          uploadKey?: undefined;
          uploadUrl?: undefined;
          cardId?: undefined;
        };
  };
  "cards:viewHasHiddenCards": {
    kind: "query";
    args: {
      folderId?: Id<"folders"> | undefined;
      view?: "archive" | "favorites" | "trash" | "all" | undefined;
    };
    returns: boolean;
  };
  "dataExport:cancelExport": {
    kind: "mutation";
    args: { jobId: Id<"exportJobs"> };
    returns: { canceled: boolean };
  };
  "dataExport:getExportDownloadUrl": {
    kind: "action";
    args: { jobId: Id<"exportJobs"> };
    returns: { url: string; expiresInSeconds: number } | null;
  };
  "dataExport:getLatestExport": {
    kind: "query";
    args: {};
    returns: {
      job: {
        id: Id<"exportJobs">;
        status:
          | "pending"
          | "failed"
          | "ready"
          | "running"
          | "canceled"
          | "expired";
        cardCount: number | undefined;
        filesIncluded: number | undefined;
        filesOmitted: number | undefined;
        artifactBytes: number | undefined;
        processedCount: number | undefined;
        stage: "snapshotting" | "archiving" | undefined;
        failureClass:
          | "canceled"
          | "cap_exceeded"
          | "archive_failed"
          | "storage_failed"
          | "unknown"
          | undefined;
        createdAt: number;
        updatedAt: number;
        completedAt: number | undefined;
        expiresAt: number | undefined;
        downloadAvailable: boolean;
      } | null;
      canStartNew: boolean;
      quotaResetMs: number;
    } | null;
  };
  "dataExport:startExport": {
    kind: "mutation";
    args: {};
    returns:
      | {
          started: boolean;
          reason: "already_active";
          job: {
            id: Id<"exportJobs">;
            status:
              | "pending"
              | "failed"
              | "ready"
              | "running"
              | "canceled"
              | "expired";
            cardCount: number | undefined;
            filesIncluded: number | undefined;
            filesOmitted: number | undefined;
            artifactBytes: number | undefined;
            processedCount: number | undefined;
            stage: "snapshotting" | "archiving" | undefined;
            failureClass:
              | "canceled"
              | "cap_exceeded"
              | "archive_failed"
              | "storage_failed"
              | "unknown"
              | undefined;
            createdAt: number;
            updatedAt: number;
            completedAt: number | undefined;
            expiresAt: number | undefined;
            downloadAvailable: boolean;
          };
          quotaResetMs?: undefined;
        }
      | {
          started: boolean;
          reason: "quota_exceeded";
          quotaResetMs: number;
          job?: undefined;
        }
      | {
          started: boolean;
          job: {
            id: Id<"exportJobs">;
            status:
              | "pending"
              | "failed"
              | "ready"
              | "running"
              | "canceled"
              | "expired";
            cardCount: number | undefined;
            filesIncluded: number | undefined;
            filesOmitted: number | undefined;
            artifactBytes: number | undefined;
            processedCount: number | undefined;
            stage: "snapshotting" | "archiving" | undefined;
            failureClass:
              | "canceled"
              | "cap_exceeded"
              | "archive_failed"
              | "storage_failed"
              | "unknown"
              | undefined;
            createdAt: number;
            updatedAt: number;
            completedAt: number | undefined;
            expiresAt: number | undefined;
            downloadAvailable: boolean;
          };
          reason?: undefined;
          quotaResetMs?: undefined;
        };
  };
  "dataImport:getImportFailureSamples": {
    kind: "query";
    args: { jobId: Id<"importJobs"> };
    returns: { sourceIndex: number; item: string; reason: string }[];
  };
  "dataImport:getLatestImport": {
    kind: "query";
    args: {};
    returns: {
      id: Id<"importJobs">;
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
      phase: string;
      fileName: string;
      fileSize: number;
      fileLastModified: number;
      parsedCount: number;
      processedCount: number;
      createdCount: number;
      skippedCount: number;
      failedCount: number;
      failureClass: string | undefined;
      reportAvailable: boolean;
      createdAt: number;
      updatedAt: number;
      completedAt: number | undefined;
    } | null;
  };
  "dataImport:recordImportPart": {
    kind: "mutation";
    args: {
      jobId: Id<"importJobs">;
      size: number;
      partNumber: number;
      etag: string;
    };
    returns: null;
  };
  "fileUploads:completeMultipartUpload": {
    kind: "action";
    args: { sessionId: Id<"fileUploadSessions"> };
    returns: { etag: string; size: number; uploadKey: string };
  };
  "fileUploads:prepareMultipartUpload": {
    kind: "action";
    args: {
      fileSize: number;
      fileName: string;
      fileLastModified: number;
      fileType: string;
    };
    returns: SessionResponse;
  };
  "fileUploads:recordMultipartPart": {
    kind: "mutation";
    args: {
      sessionId: Id<"fileUploadSessions">;
      size: number;
      partNumber: number;
      etag: string;
    };
    returns: null;
  };
  "folders:addCardsToFolder": {
    kind: "mutation";
    args: { folderId: Id<"folders">; cardIds: Id<"cards">[] };
    returns: {
      failedIds: Id<"cards">[];
      folderLimitIds: Id<"cards">[];
      updatedIds: Id<"cards">[];
    };
  };
  "folders:createFolder": {
    kind: "mutation";
    args: {
      query?: string | undefined;
      kind?: "manual" | "smart" | undefined;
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
      autoFileQuery?: string | null | undefined;
      autoFileEnabled?: boolean | undefined;
      name: string;
    };
    returns: {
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
      ruleRunId?: Id<"folderRuleRuns"> | undefined;
      rules?:
        | {
            autoTags: string[];
            autoFile: { query: string; enabled: boolean } | null;
          }
        | undefined;
      name: string;
      updatedAt: number;
      kind: "manual" | "smart";
      createdAt: number;
      activeCardCount: number;
      _id: Id<"folders">;
    };
  };
  "folders:deleteFolder": {
    kind: "mutation";
    args: { folderId: string };
    returns: string & { __tableName: "folders" };
  };
  "folders:getFolder": {
    kind: "query";
    args: { folderId: string };
    returns: {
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
      ruleRunId?: Id<"folderRuleRuns"> | undefined;
      rules?:
        | {
            autoTags: string[];
            autoFile: { query: string; enabled: boolean } | null;
          }
        | undefined;
      name: string;
      updatedAt: number;
      kind: "manual" | "smart";
      createdAt: number;
      activeCardCount: number;
      _id: Id<"folders">;
    } | null;
  };
  "folders:getFolderRuleRun": {
    kind: "query";
    args: { folderId: Id<"folders">; runId: Id<"folderRuleRuns"> };
    returns: FolderRuleRunSummary | null;
  };
  "folders:listFolders": {
    kind: "query";
    args: {};
    returns: {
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
      ruleRunId?: Id<"folderRuleRuns"> | undefined;
      rules?:
        | {
            autoTags: string[];
            autoFile: { query: string; enabled: boolean } | null;
          }
        | undefined;
      name: string;
      updatedAt: number;
      kind: "manual" | "smart";
      createdAt: number;
      activeCardCount: number;
      _id: Id<"folders">;
    }[];
  };
  "folders:previewFolderRule": {
    kind: "query";
    args: { query: string };
    returns:
      | { error: string; matches?: undefined; capped?: undefined }
      | { matches: number; capped: boolean; error?: undefined }
      | null;
  };
  "folders:removeCardsFromFolder": {
    kind: "mutation";
    args: { folderId: Id<"folders">; cardIds: Id<"cards">[] };
    returns: {
      failedIds: Id<"cards">[];
      folderLimitIds: Id<"cards">[];
      updatedIds: Id<"cards">[];
    };
  };
  "folders:restoreFolder": {
    kind: "mutation";
    args: { folderId: Id<"folders"> };
    returns: {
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
      ruleRunId?: Id<"folderRuleRuns"> | undefined;
      rules?:
        | {
            autoTags: string[];
            autoFile: { query: string; enabled: boolean } | null;
          }
        | undefined;
      name: string;
      updatedAt: number;
      kind: "manual" | "smart";
      createdAt: number;
      activeCardCount: number;
      _id: Id<"folders">;
    };
  };
  "folders:setCardFolders": {
    kind: "mutation";
    args: { folderIds: Id<"folders">[]; cardId: Id<"cards"> };
    returns: Id<"folders">[];
  };
  "folders:undoFolderRuleRun": {
    kind: "mutation";
    args: { folderId: Id<"folders">; runId: Id<"folderRuleRuns"> };
    returns: FolderRuleRunSummary;
  };
  "folders:updateFolder": {
    kind: "mutation";
    args: {
      name?: string | undefined;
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
        | null
        | undefined;
      autoTags?: string[] | undefined;
      autoFileQuery?: string | null | undefined;
      autoFileEnabled?: boolean | undefined;
      folderId: string;
    };
    returns: {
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
      ruleRunId?: Id<"folderRuleRuns"> | undefined;
      rules?:
        | {
            autoTags: string[];
            autoFile: { query: string; enabled: boolean } | null;
          }
        | undefined;
      name: string;
      updatedAt: number;
      kind: "manual" | "smart";
      createdAt: number;
      activeCardCount: number;
      _id: Id<"folders">;
    };
  };
  "highlight/highlights:create": {
    kind: "mutation";
    args: {
      prefix?: string | undefined;
      suffix?: string | undefined;
      note?: string | undefined;
      quote: string;
      cardId: Id<"cards">;
      start: number;
      end: number;
      articleKey: string;
    };
    returns: {
      created: boolean;
      highlight: {
        prefix?: string | undefined;
        suffix?: string | undefined;
        start?: number | undefined;
        end?: number | undefined;
        articleKey?: string | undefined;
        note?: string | undefined;
        unanchored?: true | undefined;
        _creationTime: number;
        userId: string;
        quote: string;
        source: "import" | "reader" | "api";
        updatedAt: number;
        createdAt: number;
        cardId: Id<"cards">;
        _id: Id<"highlights">;
      };
      merged: boolean;
    };
  };
  "highlight/highlights:listForCard": {
    kind: "query";
    args: { cardId: Id<"cards"> };
    returns: Doc<"highlights">[];
  };
  "highlight/highlights:remove": {
    kind: "mutation";
    args: { highlightId: string };
    returns: {
      prefix?: string | undefined;
      suffix?: string | undefined;
      start?: number | undefined;
      end?: number | undefined;
      articleKey?: string | undefined;
      note?: string | undefined;
      unanchored?: true | undefined;
      _creationTime: number;
      userId: string;
      quote: string;
      source: "import" | "reader" | "api";
      updatedAt: number;
      createdAt: number;
      cardId: Id<"cards">;
      _id: Id<"highlights">;
    };
  };
  "highlight/highlights:updateNote": {
    kind: "mutation";
    args: { note: string | null; highlightId: string };
    returns: {
      prefix?: string | undefined;
      suffix?: string | undefined;
      start?: number | undefined;
      end?: number | undefined;
      articleKey?: string | undefined;
      note?: string | undefined;
      unanchored?: true | undefined;
      _creationTime: number;
      userId: string;
      quote: string;
      source: "import" | "reader" | "api";
      updatedAt: number;
      createdAt: number;
      cardId: Id<"cards">;
      _id: Id<"highlights">;
    };
  };
  "importUpload:cancelImport": {
    kind: "action";
    args: { jobId: Id<"importJobs"> };
    returns: { canceled: boolean };
  };
  "importUpload:completeImportUpload": {
    kind: "action";
    args: { jobId: Id<"importJobs"> };
    returns: null;
  };
  "importUpload:createImportUpload": {
    kind: "action";
    args: {
      fileSize: number;
      fileName: string;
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
    };
    returns: {
      jobId: Id<"importJobs">;
      uploadedParts: number[];
      parts: { url: string; partNumber: number }[];
      partSize: number;
    };
  };
  "importUpload:getImportReportUrl": {
    kind: "action";
    args: { jobId: Id<"importJobs"> };
    returns: string;
  };
  "importUpload:resumeImportUpload": {
    kind: "action";
    args: { fileSize: number; fileName: string; fileLastModified: number };
    returns: {
      jobId: Id<"importJobs">;
      uploadedParts: number[];
      parts: { url: string; partNumber: number }[];
      partSize: number;
    };
  };
  "inbound/settings:disable": {
    kind: "mutation";
    args: {};
    returns: null;
  };
  "inbound/settings:enable": {
    kind: "mutation";
    args: {};
    returns: null;
  };
  "inbound/settings:getMine": {
    kind: "query";
    args: {};
    returns: {
      address: string;
      enabled: boolean;
      lastReceivedAt: number | null;
      sender: string;
      senderVerified: boolean;
    } | null;
  };
  "search/relevanceActions:requestRelevanceScores": {
    kind: "action";
    args: {
      sort?: "shuffle" | "relevance" | "newest" | "oldest" | undefined;
      folderId?: Id<"folders"> | undefined;
      tag?: string | undefined;
      mode?: "semantic" | "hybrid" | "keyword" | undefined;
      types?:
        | (
            | "text"
            | "link"
            | "image"
            | "video"
            | "audio"
            | "document"
            | "palette"
            | "quote"
          )[]
        | undefined;
      retryKey?: string | undefined;
      favoritesOnly?: boolean | undefined;
      searchQuery?: string | undefined;
      showTrashOnly?: boolean | undefined;
      showArchivedOnly?: boolean | undefined;
      styleFilters?: string[] | undefined;
      hueFilters?: string[] | undefined;
      hexFilters?: string[] | undefined;
      createdAtRange?: { start: number; end: number } | undefined;
      shuffleSeed?: number | undefined;
      folderQuery?: string | undefined;
      useRelevanceScores?: boolean | undefined;
      excludePinned?: boolean | undefined;
    };
    returns: { outcome: RelevanceOutcome };
  };
  "search/semanticActions:requestSemanticResults": {
    kind: "action";
    args: {
      folderId?: Id<"folders"> | undefined;
      folderQuery?: string | undefined;
      searchQuery: string;
    };
    returns: { outcome: SemanticOutcome };
  };
  "securitySessions:listAuthkitSessions": {
    kind: "action";
    args: {
      paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
      };
    };
    returns: SessionPage;
  };
  "securitySessions:revokeAuthkitSession": {
    kind: "action";
    args: { sessionId: string };
    returns: null;
  };
  "securitySessions:revokeOtherAuthkitSessions": {
    kind: "action";
    args: {};
    returns: { hasMore: boolean; revokedCount: number };
  };
  "settings/preferences:getPreferences": {
    kind: "query";
    args: {};
    returns: {
      locale: "en" | "es" | "pt-BR" | "de" | "fr" | "ja" | "ko" | "zh-Hans";
    } | null;
  };
  "settings/preferences:setLocale": {
    kind: "mutation";
    args: { locale: string };
    returns: {
      locale: "en" | "es" | "pt-BR" | "de" | "fr" | "ja" | "ko" | "zh-Hans";
    };
  };
  "tags:getLatestTagOperation": {
    kind: "query";
    args: {};
    returns: TagOperationSummary | null;
  };
  "tags:getTagOperation": {
    kind: "query";
    args: { operationId: string };
    returns: {
      completedAt?: number | undefined;
      error?: string | undefined;
      to?: string | undefined;
      status: "completed" | "failed" | "running";
      updatedAt: number;
      kind: "rename" | "merge" | "delete";
      createdAt: number;
      from: string;
      total: number;
      processed: number;
      changed: number;
      _id: Id<"tagOperations">;
    } | null;
  };
  "tags:listTagSummary": {
    kind: "query";
    args: {};
    returns: {
      items: { label?: string | undefined; name: string; count: number }[];
      isComplete: boolean;
      computedAt: number;
      isRefreshing: boolean;
    } | null;
  };
  "tags:requestTagSummary": {
    kind: "mutation";
    args: {};
    returns: null;
  };
  "tags:startTagOperation": {
    kind: "mutation";
    args: {
      to?: string | undefined;
      kind: "rename" | "merge" | "delete";
      from: string;
    };
    returns: {
      completedAt?: number | undefined;
      error?: string | undefined;
      to?: string | undefined;
      status: "completed" | "failed" | "running";
      updatedAt: number;
      kind: "rename" | "merge" | "delete";
      createdAt: number;
      from: string;
      total: number;
      processed: number;
      changed: number;
      _id: Id<"tagOperations">;
    };
  };
  "workosBootstrap:ensureUser": {
    kind: "mutation";
    args: {};
    returns:
      | { teakUserId: string; status: "ok" }
      | { status: "verify_email" }
      | { status: "frozen" }
      | { status: "quarantined"; reason: string };
  };
  "workosBootstrap:ensureUserWithSignup": {
    kind: "mutation";
    args: {
      authMethod?: string | undefined;
      platform?: "web" | "apple" | "android" | undefined;
    };
    returns:
      | { teakUserId: string; status: "ok" }
      | { status: "verify_email" }
      | { status: "frozen" }
      | { status: "quarantined"; reason: string };
  };
  "workosConsents:disconnectConnection": {
    kind: "action";
    args: { consentId: string };
    returns: null;
  };
  "workosConsents:listConnections": {
    kind: "query";
    args: {
      retryKey?: string | undefined;
      paginationOpts: {
        id?: number;
        endCursor?: string | null;
        maximumRowsRead?: number;
        maximumBytesRead?: number;
        numItems: number;
        cursor: string | null;
      };
    };
    returns: ConnectionPage;
  };
}
