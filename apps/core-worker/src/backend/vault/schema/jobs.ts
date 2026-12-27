import { flag, json, systemFields, whole } from "../../schema/columns";
import {
  index,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "../../schema/table";

export const exportJobs = sqliteTable(
  "export_jobs",
  {
    ...systemFields(),
    status: text("status").notNull(),
    workflowId: text("workflow_id"),
    cancelRequested: flag("cancel_requested"),
    artifactKey: text("artifact_key"),
    artifactBytes: whole("artifact_bytes"),
    cardCount: whole("card_count"),
    filesIncluded: whole("files_included"),
    filesOmitted: whole("files_omitted"),
    processedCount: whole("processed_count"),
    stage: text("stage"),
    failureClass: text("failure_class"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    startedAt: whole("started_at"),
    completedAt: whole("completed_at"),
    quotaCountedAt: whole("quota_counted_at"),
    expiresAt: whole("expires_at"),
  },
  (t) => [
    index("export_jobs_created_at").on(t.createdAt),
    index("export_jobs_status").on(t.status),
    index("export_jobs_status_expires").on(t.status, t.expiresAt),
  ]
);

export const importJobs = sqliteTable(
  "import_jobs",
  {
    ...systemFields(),
    mode: text("mode").notNull(),
    status: text("status").notNull(),
    phase: text("phase").notNull(),
    fileName: text("file_name").notNull(),
    fileSize: whole("file_size").notNull(),
    fileLastModified: whole("file_last_modified").notNull(),
    sourceKey: text("source_key").notNull(),
    sourceEtag: text("source_etag"),
    completionClaim: json("completion_claim"),
    workflowId: text("workflow_id"),
    cancelRequested: flag("cancel_requested"),
    parsedCount: whole("parsed_count").notNull(),
    processedCount: whole("processed_count").notNull(),
    createdCount: whole("created_count").notNull(),
    skippedCount: whole("skipped_count").notNull(),
    failedCount: whole("failed_count").notNull(),
    reportKey: text("report_key"),
    failureClass: text("failure_class"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    startedAt: whole("started_at"),
    completedAt: whole("completed_at"),
    stagedItems: json("staged_items"),
  },
  (t) => [
    index("import_jobs_created_at").on(t.createdAt),
    index("import_jobs_status").on(t.status),
  ]
);

export const importJobItems = sqliteTable(
  "import_job_items",
  {
    ...systemFields(),
    jobId: text("job_id").notNull(),
    sourceIndex: whole("source_index").notNull(),
    status: text("status").notNull(),
    type: text("type").notNull(),
    content: text("content").notNull(),
    url: text("url"),
    urlKey: text("url_key"),
    tags: json<string[]>("tags"),
    notes: text("notes"),
    isFavorited: flag("is_favorited"),
    isArchived: flag("is_archived"),
    metadataTitle: text("metadata_title"),
    folders: json<string[]>("folders"),
    colors: json("colors"),
    importedCreatedAt: whole("imported_created_at"),
    importedSavedAt: whole("imported_saved_at"),
    importedCompletedAt: whole("imported_completed_at"),
    importedPinPosition: real("imported_pin_position"),
    filePath: text("file_path"),
    fileName: text("file_name"),
    fileSize: whole("file_size"),
    mimeType: text("mime_type"),
    duration: real("duration"),
    width: whole("width"),
    height: whole("height"),
    extractedFileKey: text("extracted_file_key"),
    cardId: text("card_id"),
    failureCode: text("failure_code"),
    failureReason: text("failure_reason"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [
    index("import_job_items_job_source").on(t.jobId, t.sourceIndex),
    index("import_job_items_job_status_source").on(
      t.jobId,
      t.status,
      t.sourceIndex
    ),
  ]
);

/** `fileUploadSessions`: a multipart upload in progress. */
export const fileUploadSessions = sqliteTable(
  "file_upload_sessions",
  {
    ...systemFields(),
    identityKey: text("identity_key"),
    teakUserId: text("teak_user_id"),
    sourceKey: text("source_key").notNull(),
    uploadId: text("upload_id").notNull(),
    fileName: text("file_name").notNull(),
    fileSize: whole("file_size").notNull(),
    fileType: text("file_type").notNull(),
    fileLastModified: whole("file_last_modified").notNull(),
    partSize: whole("part_size").notNull(),
    parts: json("parts").notNull(),
    completedEtag: text("completed_etag"),
    completedSize: whole("completed_size"),
    status: text("status").notNull(),
    expiresAt: whole("expires_at").notNull(),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    importJobId: text("import_job_id"),
  },
  (t) => [
    index("file_upload_sessions_file").on(
      t.fileName,
      t.fileSize,
      t.fileLastModified
    ),
    index("file_upload_sessions_source_key").on(t.sourceKey),
    index("file_upload_sessions_expires_at").on(t.expiresAt),
    index("file_upload_sessions_import_job").on(t.importJobId),
  ]
);

/** `pendingFileCards`: the card an upload becomes, and the one it became. */
export const pendingFileCards = sqliteTable(
  "pending_file_cards",
  {
    ...systemFields(),
    sourceKey: text("source_key").notNull(),
    saveId: text("save_id"),
    fileName: text("file_name").notNull(),
    fileSize: whole("file_size").notNull(),
    fileType: text("file_type").notNull(),
    card: json("card").notNull(),
    source: text("source").notNull(),
    cardId: text("card_id"),
    createdAt: whole("created_at").notNull(),
    expiresAt: whole("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("pending_file_cards_source_key").on(t.sourceKey),
    index("pending_file_cards_save_id").on(t.saveId),
    index("pending_file_cards_expires_at").on(t.expiresAt),
  ]
);

export const linkPasteJobs = sqliteTable(
  "link_paste_jobs",
  {
    ...systemFields(),
    urls: json<string[]>("urls").notNull(),
    total: whole("total").notNull(),
    omittedOverLimit: whole("omitted_over_limit").notNull(),
    omittedRepeats: whole("omitted_repeats").notNull(),
    omittedUnsafe: whole("omitted_unsafe").notNull(),
    nextIndex: whole("next_index").notNull(),
    created: whole("created").notNull(),
    resaved: whole("resaved").notNull(),
    failed: whole("failed").notNull(),
    attempts: whole("attempts").notNull(),
    status: text("status").notNull(),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    finishedAt: whole("finished_at"),
  },
  (t) => [
    index("link_paste_jobs_status").on(t.status),
    index("link_paste_jobs_status_finished").on(t.status, t.finishedAt),
  ]
);

export const inboundEmailReceipts = sqliteTable(
  "inbound_email_receipts",
  {
    ...systemFields(),
    messageKey: text("message_key").notNull(),
    outcome: text("outcome").notNull(),
    cardIds: json<string[]>("card_ids").notNull(),
    createdAt: whole("created_at").notNull(),
    pendingAttachments: json("pending_attachments"),
  },
  (t) => [
    index("inbound_email_receipts_message_key").on(t.messageKey),
    index("inbound_email_receipts_created_at").on(t.createdAt),
  ]
);
