import { index, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { convexSystemFields, flag, json, whole } from "../../schema/columns";

// Imports, exports, uploads, pasted links and saved emails: work one user
// starts that runs in the background.

/** Convex `exportJobs`. */
export const exportJobs = sqliteTable(
  "export_jobs",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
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

/** Convex `importJobs`. */
export const importJobs = sqliteTable(
  "import_jobs",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    mode: text("mode").notNull(),
    status: text("status").notNull(),
    phase: text("phase").notNull(),
    fileName: text("file_name").notNull(),
    fileSize: whole("file_size").notNull(),
    fileLastModified: whole("file_last_modified").notNull(),
    sourceKey: text("source_key").notNull(),
    sourceEtag: text("source_etag"),
    uploadId: text("upload_id"),
    uploadExpiresAt: whole("upload_expires_at"),
    uploadedParts: json("uploaded_parts"),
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
    index("import_jobs_status_upload_expires").on(t.status, t.uploadExpiresAt),
  ]
);

/** Convex `importJobItems`: one item of an import (failed ones, lately). */
export const importJobItems = sqliteTable(
  "import_job_items",
  {
    ...convexSystemFields(),
    jobId: text("job_id").notNull(),
    userId: text("user_id").notNull(),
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

/** Convex `fileUploadSessions`: a multipart upload in progress. */
export const fileUploadSessions = sqliteTable(
  "file_upload_sessions",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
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
  },
  (t) => [
    index("file_upload_sessions_file").on(
      t.fileName,
      t.fileSize,
      t.fileLastModified
    ),
    index("file_upload_sessions_source_key").on(t.sourceKey),
    index("file_upload_sessions_expires_at").on(t.expiresAt),
  ]
);

/** Convex `linkPasteJobs`: pasted links, saved one by one. */
export const linkPasteJobs = sqliteTable(
  "link_paste_jobs",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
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

/** Convex `inboundEmailReceipts`: one per email saved, so none saves twice. */
export const inboundEmailReceipts = sqliteTable(
  "inbound_email_receipts",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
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
