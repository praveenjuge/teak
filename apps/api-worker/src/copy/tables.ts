import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as global from "../global/schema";
import * as vault from "../vault/schema";
import { type TableCodec, tableCodec } from "./codec";

/** A Convex table name, or `<component>:<table>` (packages/convex/accountCopy.ts). */
type CopiedTable = string;

// Where each Convex table a user has rows in lives in teak-api, and why. The
// tables Convex leaves behind, and why, are `NOT_COPIED` in
// packages/convex/accountCopy.ts; `tables.test.ts` checks the two lists
// together name every Convex table.

/** Which of a user's rows in a D1 table the copy owns. */
export interface GlobalScope {
  /** A WHERE clause with one `?`, the Teak user ID. */
  where: string;
}

interface CopySpecBase {
  convex: CopiedTable;
  /** Rows per page read from Convex (the copy halves it on a failed read). */
  pageSize: number;
  table: SQLiteTable;
  why: string;
}

export type CopySpec = CopySpecBase &
  (
    | { home: "vault"; nullable?: undefined; scope?: undefined }
    | { home: "global"; nullable?: readonly string[]; scope: GlobalScope }
  );

const byUser = (column = "user_id"): GlobalScope => ({
  where: `"${column}" = ?`,
});

const PAGE = 200;
// Cards and their text can be large; keep a page well under Convex's limits.
const LARGE_PAGE = 50;

const inVault = (
  convex: CopiedTable,
  table: SQLiteTable,
  why: string,
  pageSize = PAGE
): CopySpec => ({ convex, home: "vault", table, why, pageSize });

const inGlobal = (
  convex: CopiedTable,
  table: SQLiteTable,
  why: string,
  scope: GlobalScope,
  nullable?: readonly string[]
): CopySpec => ({
  convex,
  home: "global",
  table,
  why,
  scope,
  pageSize: PAGE,
  ...(nullable ? { nullable } : {}),
});

const PER_USER = "One user's rows; nothing reads them across users.";
const PER_USER_SWEPT =
  "One user's rows; Convex sweeps them across users by expiry, which the vault's own alarm does instead.";

/**
 * Every copied table, in copy order: a parent before its children, so a
 * D1 scope that follows a parent (billing) sees it. Rows are pruned in the
 * reverse order.
 */
export const COPY_SPECS: readonly CopySpec[] = [
  inGlobal(
    "users",
    global.users,
    "Sign-in maps a WorkOS user to a Teak user ID before any vault is known, and email lookups span users.",
    byUser("teak_user_id")
  ),
  inGlobal(
    "workosConsents",
    global.workosConsents,
    "WorkOS events name a consent or a WorkOS user, not a Teak user.",
    byUser()
  ),
  inGlobal(
    "apiIdempotencyKeys",
    global.apiIdempotencyKeys,
    "Checked at the API edge before the vault opens, and swept across users by expiry (phase 8 put it here).",
    byUser()
  ),
  inGlobal(
    "accountDeletionStates",
    global.accountDeletionStates,
    "Deletion runs outlive the vault they empty, and a sweep resumes stalled ones across users.",
    byUser()
  ),
  inGlobal(
    "accountStorageObjects",
    global.accountStorageObjects,
    "The R2 ledger: the Core Worker asks who owns a key, not what a user owns.",
    byUser()
  ),
  inGlobal(
    "inboundEmailSettings",
    global.inboundEmailSettings,
    "Save by email checks a sender is turned on before it opens their vault.",
    byUser()
  ),
  inGlobal(
    "polar:customers",
    global.billingCustomers,
    "Polar webhooks name a customer, not a Teak user.",
    byUser()
  ),
  inGlobal(
    "polar:subscriptions",
    global.billingSubscriptions,
    "Polar webhooks name a subscription or customer, not a Teak user.",
    {
      where: `"customer_id" IN (SELECT "id" FROM "billing_customers" WHERE "user_id" = ?)`,
    },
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
    "Polar's catalog, not anyone's rows: each copy carries all of it, so a copied subscription finds its product. Polar's product webhooks keep it after the move.",
    { where: "? IS NOT NULL" },
    ["modifiedAt", "description"]
  ),
  inGlobal(
    "apiKeys:apiKeys",
    global.apiKeys,
    "`/v1` finds a key by its lookup prefix before it knows the owner, so its vault.",
    byUser("owner_id")
  ),
  inVault("cards", vault.cards, PER_USER, LARGE_PAGE),
  inVault(
    "cardSearchDocuments",
    vault.cardSearchDocuments,
    "One user's rows, and FTS5's content table: keyword search runs inside the vault.",
    LARGE_PAGE
  ),
  inVault(
    "cardTextContents",
    vault.cardTextContents,
    "One user's rows, and FTS5's content table for document, article and transcript text.",
    LARGE_PAGE
  ),
  inVault("cardSearchTags", vault.cardSearchTags, PER_USER),
  inVault(
    "cardSearchTagSyncStates",
    vault.cardSearchTagSyncStates,
    "One card's sync state; read through the user's cards.",
    LARGE_PAGE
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
    "One folder's count shards; read through the user's folders."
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
  inVault("userCardUsageShards", vault.userCardUsageShards, PER_USER),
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
  inVault(
    "fileUploadSessions",
    vault.fileUploadSessions,
    PER_USER_SWEPT,
    LARGE_PAGE
  ),
  inVault("linkPasteJobs", vault.linkPasteJobs, PER_USER_SWEPT),
  inVault("inboundEmailReceipts", vault.inboundEmailReceipts, PER_USER_SWEPT),
];

/** Component tables the copy leaves behind: the rate limiter's, which has no home. */
export const NOT_COPIED_COMPONENT_TABLES: Record<string, string> = {
  "rateLimiterV2:rateLimits":
    "No home. Rate limits move to the Workers Rate Limiting binding and per-user quotas in the vault (phase 13); a moved account starts with fresh windows.",
};

const codecs = new Map<string, TableCodec>(
  COPY_SPECS.map((spec) => [
    spec.convex,
    tableCodec(spec.table, { nullable: spec.nullable }),
  ])
);

/** The codec for a copied table's rows. */
export const codecFor = (spec: CopySpec): TableCodec => {
  const codec = codecs.get(spec.convex);
  if (!codec) {
    throw new Error(`no codec for ${spec.convex}`);
  }
  return codec;
};

/** The spec for a Convex table name, if the copy knows it. */
export const copySpec = (convex: string): CopySpec | undefined =>
  COPY_SPECS.find((spec) => spec.convex === convex);
