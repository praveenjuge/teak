// Named results of the app API and the workflow RPC.
// Frozen from Convex's inferred types when Teak left Convex (Dec 2026); edit by hand from here on.

import type { MinimumAppVersions } from "./appVersions";
import type { Doc, Id } from "./model";

/** One page of a paginated read. */
export interface PaginationResult<T> {
  continueCursor: string;
  isDone: boolean;
  page: T[];
  pageStatus?: "SplitRecommended" | "SplitRequired" | null;
  splitCursor?: string | null;
}

export type PublicAuthMode = {
  accountChangesPaused: boolean;
  authKitClientId?: string | undefined;
  minimumAppVersions: MinimumAppVersions;
  primary: "workos";
  signupsDisabled: boolean;
};

export type SavedLinkedPdf = {
  cardId: string & { __tableName: "cards" };
  created: boolean;
};

export type BulkCardActionResult = {
  failedIds: Id<"cards">[];
  failures?: { cardId: Id<"cards">; code: string }[] | undefined;
  updatedIds: Id<"cards">[];
};

export type CreateCardOutcome = {
  cardId: string & { __tableName: "cards" };
  outcome: "created" | "resaved" | "inTrash";
  wasArchived?: boolean | undefined;
  wasTrashed?: boolean | undefined;
};

export type CardWithUrls = Doc<"cards"> & { aiTranscript?: string } & {
  fileUrl?: string;
  detailUrl?: string;
  thumbnailUrl?: string;
  compactUrl?: string;
  placeholderUrl?: string;
  screenshotUrl?: string;
  scrubUrl?: string;
  linkPreviewMedia?: Array<{
    contentType?: string;
    height?: number;
    posterContentType?: string;
    posterHeight?: number;
    posterUrl?: string;
    posterWidth?: number;
    type: "image" | "video";
    url: string;
    width?: number;
  }>;
  linkPreviewImageUrl?: string;
  hasThumbnailOverride?: true;
  hasOcrText?: true;
  matchedByMeaning?: true;
  articleUrl?: string;
  articleImageUrls?: string[];
};

export type SessionResponse = {
  partSize: number;
  partUrls: { partNumber: number; uploadUrl: string }[];
  sessionId: string & { __tableName: "fileUploadSessions" };
  uploadedParts: number[];
  uploadKey: string;
};

export type FolderRuleRunSummary = {
  _id: string & { __tableName: "folderRuleRuns" };
  canUndo: boolean;
  changedCount: number;
  completedAt?: number | undefined;
  createdAt: number;
  filedCount: number;
  folderId: string & { __tableName: "folders" };
  status: "done" | "running" | "undoing" | "undone" | "superseded";
  taggedCount: number;
};

export type RelevanceOutcome =
  | "skipped"
  | "ok"
  | "unavailable"
  | "rate_limited";

export type SemanticOutcome =
  | "pending"
  | "skipped"
  | "ok"
  | "unavailable"
  | "rate_limited"
  | "anchor_unavailable";

export type SessionPage = {
  continueCursor: string;
  isDone: boolean;
  page: DisplaySession[];
};

export type TagOperationSummary = {
  _id: string & { __tableName: "tagOperations" };
  changed: number;
  completedAt?: number | undefined;
  createdAt: number;
  error?: string | undefined;
  from: string;
  kind: "rename" | "merge" | "delete";
  processed: number;
  status: "completed" | "failed" | "running";
  to?: string | undefined;
  total: number;
  updatedAt: number;
};

export type ConnectionPage = {
  continueCursor: string;
  isDone: boolean;
  page: {
    name: string;
    consentId: string;
    clientId: string;
    connectedAt: number;
    lastUsedAt: number;
  }[];
};

export type AccountDeletionFailureReason =
  | "storage_source_changed"
  | "object_write_pending"
  | "analytics_deletion_failed";

export type ExportCardRow = { hasHighlights?: true } & Pick<
  Doc<"cards">,
  | "type"
  | "content"
  | "url"
  | "sourceUrl"
  | "sourceTitle"
  | "fileKey"
  | "tags"
  | "notes"
  | "isFavorited"
  | "pinPosition"
  | "isArchived"
  | "completedAt"
  | "isHidden"
  | "folderIds"
  | "updatedAt"
  | "fileMetadata"
  | "metadataTitle"
  | "aiTags"
  | "aiSummary"
  | "aiLanguage"
  | "colors"
  | "createdAt"
  | "savedAt"
  | "_id"
>;

export type ExportHighlight = {
  anchored: boolean;
  createdAt: number;
  note?: string | undefined;
  quote: string;
};

export type DisplaySession = {
  agent?: SessionAgent | undefined;
  current: boolean;
  id: string;
  lastActiveAt?: number | undefined;
  name: string;
  signedInAt: number;
};

export type SessionAgent = {
  browser?: "edge" | "firefox" | "chrome" | "safari" | undefined;
  kind: "extension" | "unknown" | "browser";
  os?: "android" | "ipados" | "ios" | "macos" | "windows" | "linux" | undefined;
};
