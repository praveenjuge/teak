import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as global from "../global/schema";
import * as vault from "../vault/schema";
import { type TableCodec, tableCodec } from "./codec";

/**
 * A table's name in the app's data model (`Doc<"cards">`), or
 * `<group>:<table>` for billing and API keys.
 */
type TableName = string;

// Where each table of a user's documents lives, a vault or D1, and why, and
// the codec that stores its rows (`codecFor`). test/tableShapes.json holds
// each table's document shape, and `tables.test.ts` checks every one here
// against it.

interface DocumentTableBase {
  name: TableName;
  table: SQLiteTable;
  why: string;
}

export type DocumentTable = DocumentTableBase &
  (
    | { home: "vault"; nullable?: undefined }
    | { home: "global"; nullable?: readonly string[] }
  );

const inVault = (
  name: TableName,
  table: SQLiteTable,
  why: string
): DocumentTable => ({
  name,
  home: "vault",
  table,
  why,
});

const inGlobal = (
  name: TableName,
  table: SQLiteTable,
  why: string,
  nullable?: readonly string[]
): DocumentTable => ({
  name,
  home: "global",
  table,
  why,
  ...(nullable ? { nullable } : {}),
});

const PER_USER = "One user's rows; nothing reads them across users.";
const PER_USER_SWEPT =
  "One user's rows; the vault's own alarm sweeps them by expiry.";

/**
 * Every table of a user's documents, a parent before its children (billing's
 * subscriptions follow its customers).
 */
export const DOCUMENT_TABLES: readonly DocumentTable[] = [
  inGlobal(
    "users",
    global.users,
    "Sign-in maps a WorkOS user to a Teak user ID before any vault is known, and email lookups span users."
  ),
  inGlobal(
    "workosConsents",
    global.workosConsents,
    "WorkOS events name a consent or a WorkOS user, not a Teak user."
  ),
  inGlobal(
    "apiIdempotencyKeys",
    global.apiIdempotencyKeys,
    "Checked at the API edge before the vault opens, and swept across users by expiry."
  ),
  inGlobal(
    "accountDeletionStates",
    global.accountDeletionStates,
    "Deletion runs outlive the vault they empty, and a sweep resumes stalled ones across users."
  ),
  inGlobal(
    "accountStorageObjects",
    global.accountStorageObjects,
    "The R2 ledger: the Core Worker asks who owns a key, not what a user owns."
  ),
  inGlobal(
    "inboundEmailSettings",
    global.inboundEmailSettings,
    "Save by email checks a sender is turned on before it opens their vault."
  ),
  inGlobal(
    "polar:customers",
    global.billingCustomers,
    "Polar webhooks name a customer, not a Teak user."
  ),
  inGlobal(
    "polar:subscriptions",
    global.billingSubscriptions,
    "Polar webhooks name a subscription or customer, not a Teak user.",
    [
      "modifiedAt",
      "amount",
      "currency",
      "recurringInterval",
      "currentPeriodEnd",
      "startedAt",
      "endedAt",
      "checkoutId",
    ]
  ),
  inGlobal(
    "polar:products",
    global.billingProducts,
    "Polar's catalog, not anyone's rows; Polar's product webhooks keep it.",
    ["modifiedAt", "description"]
  ),
  inGlobal(
    "apiKeys:apiKeys",
    global.apiKeys,
    "`/v1` finds a key by its lookup prefix before it knows the owner, so its vault."
  ),
  inVault("cards", vault.cards, PER_USER),
  inVault(
    "cardSearchDocuments",
    vault.cardSearchDocuments,
    "One user's rows, and FTS5's content table: keyword search runs inside the vault."
  ),
  inVault(
    "cardTextContents",
    vault.cardTextContents,
    "One user's rows, and FTS5's content table for document, article and transcript text."
  ),
  inVault("cardSearchTags", vault.cardSearchTags, PER_USER),
  inVault(
    "cardSearchTagSyncStates",
    vault.cardSearchTagSyncStates,
    "One card's sync state; read through the user's cards."
  ),
  inVault(
    "cardEmbeddings",
    vault.cardEmbeddings,
    "The user's Vectorize ledger; the vectors stay in their Vectorize namespace."
  ),
  inVault("cardLinks", vault.cardLinks, PER_USER),
  inVault("highlights", vault.highlights, PER_USER),
  inVault("linkedPdfs", vault.linkedPdfs, PER_USER),
  inVault("linkChecks", vault.linkChecks, PER_USER),
  inVault("cardTombstones", vault.cardTombstones, PER_USER_SWEPT),
  inVault("folders", vault.folders, PER_USER),
  inVault(
    "folderCardCounts",
    vault.folderCardCounts,
    "One folder's card count; read through the user's folders."
  ),
  inVault("folderCards", vault.folderCards, PER_USER),
  inVault("folderRuleApplications", vault.folderRuleApplications, PER_USER),
  inVault("folderRuleRuns", vault.folderRuleRuns, PER_USER_SWEPT),
  inVault("folderRuleRunChanges", vault.folderRuleRunChanges, PER_USER),
  inVault("userTagSummaries", vault.userTagSummaries, PER_USER),
  inVault("userTagCounts", vault.userTagCounts, PER_USER),
  inVault("tagCountDeltas", vault.tagCountDeltas, PER_USER),
  inVault("tagSummaryRefreshes", vault.tagSummaryRefreshes, PER_USER),
  inVault("tagOperations", vault.tagOperations, PER_USER),
  inVault("userCardUsage", vault.userCardUsage, PER_USER),
  inVault("userPreferences", vault.userPreferences, PER_USER),
  inVault("vaultSetups", vault.vaultSetups, PER_USER),
  inVault("semanticSearchResults", vault.semanticSearchResults, PER_USER_SWEPT),
  inVault(
    "searchRelevanceResults",
    vault.searchRelevanceResults,
    PER_USER_SWEPT
  ),
  inVault("exportJobs", vault.exportJobs, PER_USER_SWEPT),
  inVault("importJobs", vault.importJobs, PER_USER_SWEPT),
  inVault("importJobItems", vault.importJobItems, PER_USER),
  inVault("fileUploadSessions", vault.fileUploadSessions, PER_USER_SWEPT),
  inVault("linkPasteJobs", vault.linkPasteJobs, PER_USER_SWEPT),
  inVault("inboundEmailReceipts", vault.inboundEmailReceipts, PER_USER_SWEPT),
];

const codecs = new Map<string, TableCodec>(
  DOCUMENT_TABLES.map((spec) => [
    spec.name,
    tableCodec(spec.table, { nullable: spec.nullable }),
  ])
);

/** The codec for a mapped table's rows. */
export const codecFor = (spec: DocumentTable): TableCodec => {
  const codec = codecs.get(spec.name);
  if (!codec) {
    throw new Error(`no codec for ${spec.name}`);
  }
  return codec;
};

/** The spec for a table name, if the map has it. */
export const documentTable = (name: string): DocumentTable | undefined =>
  DOCUMENT_TABLES.find((spec) => spec.name === name);
