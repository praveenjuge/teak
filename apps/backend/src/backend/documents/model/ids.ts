import { Schema } from "effect";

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
export const IdOf = <T extends TableName>(table: T) =>
  Schema.declare(
    (input: unknown): input is Id<T> => typeof input === "string",
    {
      identifier: `Id<${table}>`,
      table,
    }
  );
