import type { Schema } from "effect";
import {
  accountDeletionStates,
  accountStorageObjects,
  apiIdempotencyKeys,
  apiKeyAuthCache,
  appApiSessions,
  devPushLeases,
  inboundEmailReceipts,
  inboundEmailSettings,
  users,
  workosConsents,
} from "./model/account";
import {
  operationalRetentionStates,
  sweepCursors,
  workflowDispatches,
} from "./model/background";
import {
  cardLinks,
  cards,
  cardTextContents,
  cardTombstones,
  highlights,
  linkChecks,
  linkedPdfs,
} from "./model/cards";
import {
  folderCards,
  folderRuleApplications,
  folderRuleRunChanges,
  folderRuleRuns,
  folders,
} from "./model/folders";
import {
  exportJobs,
  fileUploadSessions,
  importJobItems,
  importJobs,
  linkPasteJobs,
  pendingFileCards,
  tagOperations,
} from "./model/jobs";
import {
  cardEmbeddings,
  cardSearchDocuments,
  cardSearchTags,
  searchRelevanceResults,
  semanticSearchResults,
} from "./model/search";
import type { TableName } from "./model/ids";

// The documents the backend stores, by table: one Effect Schema per table,
// from the files in `model/`, and `Doc<T>` read from it. What the API answers
// is in `packages/api/src/schemas`.

export type { Id, TableName } from "./model/ids";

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
