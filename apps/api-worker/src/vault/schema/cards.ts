import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { convexSystemFields, flag, json, whole } from "../../schema/columns";

// Cards and the rows that hang off one card. Every table keeps Convex's
// `userId` so a copied row reads back as the document it came from, and
// Convex's indexes without their leading `userId`: every row in a vault is
// its owner's.

/** Convex `cards`. */
export const cards = sqliteTable(
  "cards",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    content: text("content").notNull(),
    type: text("type").notNull(),
    url: text("url"),
    urlHost: text("url_host"),
    urlKey: text("url_key"),
    sourceUrl: text("source_url"),
    sourceTitle: text("source_title"),
    shuffleKey: real("shuffle_key"),
    fileKey: text("file_key"),
    thumbnailKey: text("thumbnail_key"),
    scrubKey: text("scrub_key"),
    workflowArtifactKeys: json<string[]>("workflow_artifact_keys"),
    previewKey: text("preview_key"),
    tags: json<string[]>("tags"),
    notes: text("notes"),
    isFavorited: flag("is_favorited"),
    pinPosition: real("pin_position"),
    isDeleted: flag("is_deleted"),
    deletedAt: whole("deleted_at"),
    isArchived: flag("is_archived"),
    archivedAt: whole("archived_at"),
    completedAt: whole("completed_at"),
    isHidden: flag("is_hidden"),
    folderIds: json<string[]>("folder_ids"),
    metadata: json("metadata"),
    fileMetadata: json("file_metadata"),
    metadataStatus: text("metadata_status"),
    metadataTitle: text("metadata_title"),
    metadataTitleEdited: flag("metadata_title_edited"),
    thumbnailOverride: json("thumbnail_override"),
    previousThumbnailOverride: json("previous_thumbnail_override"),
    thumbnailChangeId: text("thumbnail_change_id"),
    metadataDescription: text("metadata_description"),
    aiTags: json<string[]>("ai_tags"),
    aiSummary: text("ai_summary"),
    aiLanguage: text("ai_language"),
    aiTranscriptCharCount: whole("ai_transcript_char_count"),
    aiTranscriptPreview: text("ai_transcript_preview"),
    aiOcrText: text("ai_ocr_text"),
    ocrCheckedAt: whole("ocr_checked_at"),
    documentTextKey: text("document_text_key"),
    pageArchive: json("page_archive"),
    pendingPageSnapshotKey: text("pending_page_snapshot_key"),
    pendingPageSnapshotAt: whole("pending_page_snapshot_at"),
    article: json("article"),
    hasHighlights: flag("has_highlights"),
    highlightCount: whole("highlight_count"),
    hasExtractedText: flag("has_extracted_text"),
    extractedTextCharCount: whole("extracted_text_char_count"),
    visualStyles: json<string[]>("visual_styles"),
    aiBackfillAttempts: whole("ai_backfill_attempts"),
    aiPending: flag("ai_pending"),
    colors: json("colors"),
    colorHexes: json<string[]>("color_hexes"),
    colorHues: json<string[]>("color_hues"),
    processingStatus: json("processing_status"),
    processingRev: whole("processing_rev"),
    onboarding: text("onboarding"),
    createdAt: whole("created_at").notNull(),
    savedAt: whole("saved_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [
    index("cards_created").on(t.createdAt),
    index("cards_deleted_archived_saved").on(
      t.isDeleted,
      t.isArchived,
      t.savedAt
    ),
    index("cards_deleted_archived_type_saved").on(
      t.isDeleted,
      t.isArchived,
      t.type,
      t.savedAt
    ),
    index("cards_deleted_archived_favorited_saved").on(
      t.isDeleted,
      t.isArchived,
      t.isFavorited,
      t.savedAt
    ),
    index("cards_deleted_archived_host_saved").on(
      t.isDeleted,
      t.isArchived,
      t.urlHost,
      t.savedAt
    ),
    index("cards_deleted_archived_shuffle").on(
      t.isDeleted,
      t.isArchived,
      t.shuffleKey
    ),
    index("cards_deleted_archived_type_shuffle").on(
      t.isDeleted,
      t.isArchived,
      t.type,
      t.shuffleKey
    ),
    index("cards_deleted_archived_favorited_shuffle").on(
      t.isDeleted,
      t.isArchived,
      t.isFavorited,
      t.shuffleKey
    ),
    index("cards_pin_position").on(t.pinPosition),
    index("cards_deleted_saved").on(t.isDeleted, t.savedAt),
    index("cards_deleted_deleted_at").on(t.isDeleted, t.deletedAt),
    index("cards_ai_pending_deleted_created").on(
      t.aiPending,
      t.isDeleted,
      t.createdAt
    ),
    index("cards_updated").on(t.updatedAt),
    index("cards_url_key_deleted").on(t.urlKey, t.isDeleted),
  ]
);

/**
 * The integer row ID an FTS5 index points at (`content_rowid`), with `id`
 * still the Convex ID. A declared INTEGER PRIMARY KEY keeps its value through
 * VACUUM, which SQLite's hidden rowid does not promise.
 */
const ftsContentFields = () => ({
  seq: integer("seq").primaryKey(),
  id: text("id").notNull(),
  creationTime: real("creation_time").notNull(),
});

/**
 * Convex `cardSearchDocuments`: the text a card is found by. FTS5 indexes
 * `searchable_text` and `ocr_text` as `card_search_fts` (migration
 * 0002_card_search_fts), kept in step by triggers on this table.
 */
export const cardSearchDocuments = sqliteTable(
  "card_search_documents",
  {
    ...ftsContentFields(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    searchableText: text("searchable_text").notNull(),
    ocrText: text("ocr_text"),
    isDeleted: flag("is_deleted"),
    type: text("type").notNull(),
    isFavorited: flag("is_favorited"),
    isArchived: flag("is_archived"),
    isHidden: flag("is_hidden"),
    urlHost: text("url_host"),
    sourceUpdatedAt: whole("source_updated_at").notNull(),
    cardCreatedAt: whole("card_created_at").notNull(),
    cardSavedAt: whole("card_saved_at").notNull(),
    cardCreationTime: real("card_creation_time").notNull(),
  },
  (t) => [
    uniqueIndex("card_search_documents_id").on(t.id),
    index("card_search_documents_card").on(t.cardId),
  ]
);

/**
 * Convex `cardTextContents`: a document's, article's or transcript part's
 * text. FTS5 indexes `text` as `card_text_fts`, kept in step by triggers.
 */
export const cardTextContents = sqliteTable(
  "card_text_contents",
  {
    ...ftsContentFields(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    sourceKey: text("source_key"),
    part: whole("part"),
    charCount: whole("char_count").notNull(),
    truncated: flag("truncated").notNull(),
  },
  (t) => [
    uniqueIndex("card_text_contents_id").on(t.id),
    index("card_text_contents_card").on(t.cardId),
    index("card_text_contents_kind").on(t.kind),
  ]
);

/** Convex `cardSearchTags`: one row per tag on a card, for tag filters. */
export const cardSearchTags = sqliteTable(
  "card_search_tags",
  {
    ...convexSystemFields(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    tag: text("tag").notNull(),
    isDeleted: flag("is_deleted"),
    type: text("type").notNull(),
    isFavorited: flag("is_favorited"),
    isArchived: flag("is_archived"),
    cardCreatedAt: whole("card_created_at").notNull(),
    cardSavedAt: whole("card_saved_at").notNull(),
    sourceUpdatedAt: whole("source_updated_at").notNull(),
    syncGeneration: whole("sync_generation").notNull(),
    isCounted: flag("is_counted"),
    label: text("label"),
  },
  (t) => [
    index("card_search_tags_card_tag").on(t.cardId, t.tag),
    index("card_search_tags_card_generation").on(t.cardId, t.syncGeneration),
    index("card_search_tags_tag_deleted_saved").on(
      t.tag,
      t.isDeleted,
      t.cardSavedAt,
      t.cardId
    ),
    index("card_search_tags_tag_deleted_archived_saved").on(
      t.tag,
      t.isDeleted,
      t.isArchived,
      t.cardSavedAt,
      t.cardId
    ),
    index("card_search_tags_tag_deleted_archived_type_saved").on(
      t.tag,
      t.isDeleted,
      t.isArchived,
      t.type,
      t.cardSavedAt,
      t.cardId
    ),
    index("card_search_tags_tag_deleted_archived_favorited_saved").on(
      t.tag,
      t.isDeleted,
      t.isArchived,
      t.isFavorited,
      t.cardSavedAt,
      t.cardId
    ),
    index("card_search_tags_tag_deleted_archived_type_favorited_saved").on(
      t.tag,
      t.isDeleted,
      t.isArchived,
      t.type,
      t.isFavorited,
      t.cardSavedAt,
      t.cardId
    ),
  ]
);

/** Convex `cardSearchTagSyncStates`: a card's tag sync, step by step. */
export const cardSearchTagSyncStates = sqliteTable(
  "card_search_tag_sync_states",
  {
    ...convexSystemFields(),
    cardId: text("card_id").notNull(),
    phase: text("phase").notNull(),
    generation: whole("generation").notNull(),
    offset: whole("sync_offset").notNull(),
    pending: flag("pending").notNull(),
    sourceUpdatedAt: whole("source_updated_at"),
    userId: text("user_id"),
    tags: json<string[]>("tags"),
    aiTags: json<string[]>("ai_tags"),
    isDeleted: flag("is_deleted"),
    type: text("type"),
    isFavorited: flag("is_favorited"),
    isArchived: flag("is_archived"),
    cardCreatedAt: whole("card_created_at"),
    cardSavedAt: whole("card_saved_at"),
    tagCountsChanged: flag("tag_counts_changed"),
    tagGeneration: whole("tag_generation").notNull(),
  },
  (t) => [
    index("card_search_tag_sync_states_card").on(t.cardId),
    index("card_search_tag_sync_states_pending").on(t.pending),
  ]
);

/** Convex `cardEmbeddings`: the card's vector in Vectorize, and its upkeep. */
export const cardEmbeddings = sqliteTable(
  "card_embeddings",
  {
    ...convexSystemFields(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    shard: whole("shard"),
    namespace: text("namespace"),
    hash: text("hash"),
    embeddedAt: whole("embedded_at"),
    dueAt: whole("due_at"),
    attempts: whole("attempts"),
    lastError: text("last_error"),
    pendingVectorDeleteAt: whole("pending_vector_delete_at"),
    leaseUntil: whole("lease_until"),
  },
  (t) => [
    index("card_embeddings_card").on(t.cardId),
    index("card_embeddings_due_at").on(t.dueAt),
  ]
);

/** Convex `cardLinks`: `[[Title|teak:<id>]]` links between text cards. */
export const cardLinks = sqliteTable(
  "card_links",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    fromCardId: text("from_card_id").notNull(),
    toCardId: text("to_card_id").notNull(),
    createdAt: whole("created_at").notNull(),
  },
  (t) => [
    index("card_links_from_to").on(t.fromCardId, t.toCardId),
    index("card_links_to").on(t.toCardId),
  ]
);

/** Convex `highlights`: passages highlighted in a link's article. */
export const highlights = sqliteTable(
  "highlights",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    quote: text("quote").notNull(),
    prefix: text("prefix"),
    suffix: text("suffix"),
    start: whole("start_offset"),
    end: whole("end_offset"),
    articleKey: text("article_key"),
    note: text("note"),
    unanchored: flag("unanchored"),
    source: text("source").notNull(),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [index("highlights_card_created").on(t.cardId, t.createdAt)]
);

/** Convex `linkedPdfs`: a PDF a link points at, saved as its own card. */
export const linkedPdfs = sqliteTable(
  "linked_pdfs",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    sourceCardId: text("source_card_id").notNull(),
    pdfUrl: text("pdf_url").notNull(),
    status: text("status").notNull(),
    fileKey: text("file_key").notNull(),
    claimToken: text("claim_token").notNull(),
    cardId: text("card_id"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [
    index("linked_pdfs_source_card").on(t.sourceCardId),
    index("linked_pdfs_card").on(t.cardId),
    index("linked_pdfs_status").on(t.status),
  ]
);

/** Convex `linkChecks`: whether a link's page is still there. */
export const linkChecks = sqliteTable(
  "link_checks",
  {
    ...convexSystemFields(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    outcome: text("outcome"),
    httpStatus: whole("http_status"),
    reason: text("reason"),
    checkedAt: whole("checked_at"),
    checkingUntil: whole("checking_until"),
  },
  (t) => [index("link_checks_card").on(t.cardId)]
);

/** Convex `cardTombstones`: cards deleted for good, for API change feeds. */
export const cardTombstones = sqliteTable(
  "card_tombstones",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    deletedAt: whole("deleted_at").notNull(),
  },
  (t) => [index("card_tombstones_deleted_at").on(t.deletedAt)]
);
