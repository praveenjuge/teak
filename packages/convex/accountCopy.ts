import { v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, TableNames } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { readBounded } from "./boundedRead";

/**
 * What the copy to teak-api reads (apps/api-worker/src/copy): every row one
 * user owns, a page at a time, without writing anything. teak-api calls
 * `readPage` through the workflow RPC gateway, which signs the call.
 *
 * `__tests__/accountCopy.test.ts` fails when a schema table is in none of
 * these lists, or in more than one, so a new table is copied or says why not.
 */

interface IndexSource {
  /** The user key: `teakUserId` on `users` and upload sessions. */
  field: "teakUserId" | "userId";
  /** An index whose first field is `field`. */
  index: string;
}

/** Tables read by an index on the user's ID. */
export const COPIED_BY_INDEX = {
  users: { index: "by_teakUserId", field: "teakUserId" },
  workosConsents: { index: "by_userId_and_firstSeenAt", field: "userId" },
  cards: { index: "by_created", field: "userId" },
  vaultSetups: { index: "by_userId", field: "userId" },
  cardEmbeddings: { index: "by_userId", field: "userId" },
  semanticSearchResults: { index: "by_userId_and_key", field: "userId" },
  searchRelevanceResults: { index: "by_userId_and_key", field: "userId" },
  folders: { index: "by_userId_and_createdAt", field: "userId" },
  folderRuleApplications: { index: "by_userId", field: "userId" },
  folderRuleRuns: { index: "by_userId", field: "userId" },
  folderRuleRunChanges: { index: "by_userId", field: "userId" },
  folderCards: { index: "by_userId", field: "userId" },
  userTagSummaries: { index: "by_userId", field: "userId" },
  userTagCounts: { index: "by_userId_and_tag", field: "userId" },
  tagCountDeltas: { index: "by_userId", field: "userId" },
  tagSummaryRefreshes: { index: "by_userId", field: "userId" },
  tagOperations: { index: "by_userId_and_createdAt", field: "userId" },
  userCardUsage: { index: "by_userId", field: "userId" },
  userCardUsageShards: { index: "by_userId_and_shard", field: "userId" },
  accountDeletionStates: { index: "by_userId", field: "userId" },
  accountStorageObjects: { index: "by_userId_and_key", field: "userId" },
  cardSearchDocuments: { index: "by_userId", field: "userId" },
  cardTextContents: { index: "by_userId", field: "userId" },
  inboundEmailSettings: { index: "by_userId", field: "userId" },
  userPreferences: { index: "by_userId", field: "userId" },
  inboundEmailReceipts: { index: "by_userId", field: "userId" },
  cardLinks: { index: "by_userId", field: "userId" },
  highlights: { index: "by_userId", field: "userId" },
  linkedPdfs: { index: "by_userId", field: "userId" },
  linkChecks: { index: "by_userId", field: "userId" },
  linkPasteJobs: { index: "by_user_status", field: "userId" },
  cardSearchTags: { index: "by_user_tag_deleted_saved", field: "userId" },
  apiIdempotencyKeys: { index: "by_user_key_hash", field: "userId" },
  cardTombstones: { index: "by_userId_and_deletedAt", field: "userId" },
  exportJobs: { index: "by_user_created", field: "userId" },
  importJobs: { index: "by_user_created", field: "userId" },
  importJobItems: { index: "by_user", field: "userId" },
  fileUploadSessions: { index: "by_teak_user_file", field: "teakUserId" },
} as const satisfies Partial<Record<TableNames, IndexSource>>;

/**
 * Tables with no index on the user, read through the parent they hang off:
 * a folder's count shards, and a card's tag sync state (whose `userId` is
 * optional, so an index on it would miss older rows).
 */
export const COPIED_BY_PARENT = [
  "folderCardCounts",
  "cardSearchTagSyncStates",
] as const satisfies readonly TableNames[];

/**
 * Rows from components, read through their own queries. Polar's products are
 * its catalog, not the user's rows: every copy carries the whole catalog, so
 * a moved account's subscription finds its product.
 */
export const COPIED_FROM_COMPONENTS = [
  "polar:customers",
  "polar:subscriptions",
  "polar:products",
  "apiKeys:apiKeys",
] as const;

/** Tables the copy leaves in Convex, and why. */
export const NOT_COPIED: Partial<Record<TableNames, string>> = {
  devPushLeases:
    "Which checkout pushes code to the shared development deployment: Convex tooling, not user data.",
  workflowDispatches:
    "Convex's outbox to the Core Worker. A move waits for the account's Workflows to finish first, so nothing is left in it; teak-api keeps its own outbox.",
  sweepCursors:
    "A cursor over Convex's own `cardEmbeddings` table, meaningless outside it.",
  operationalRetentionStates:
    "A cursor over Convex's own `apiIdempotencyKeys` table; teak-api sweeps by `expires_at`.",
  appApiSessions:
    "Which AuthKit sessions Convex's app API served, so Convex can tell old builds apart: not account data, and teak-api serves no old build.",
  apiKeyAuthCache:
    "A cache in front of the API keys component. teak-api keeps each key's hash in D1 `api_keys`, one indexed read, so it has nothing to cache.",
};

export type CopiedTable =
  | keyof typeof COPIED_BY_INDEX
  | (typeof COPIED_BY_PARENT)[number]
  | (typeof COPIED_FROM_COMPONENTS)[number];

export const COPIED_TABLES: readonly CopiedTable[] = [
  ...(Object.keys(COPIED_BY_INDEX) as (keyof typeof COPIED_BY_INDEX)[]),
  ...COPIED_BY_PARENT,
  ...COPIED_FROM_COMPONENTS,
];

/** The most rows one page may ask for. */
export const ACCOUNT_COPY_MAX_PAGE = 500;

// A folder has at most `FOLDER_CARD_COUNT_SHARDS` count rows and a card one
// tag sync state; more is a row the copy reports rather than drops.
const MAX_ROWS_PER_PARENT = 16;

interface Page {
  cursor: string | null;
  /** Documents as stored (a component's without system fields). */
  docs: Record<string, unknown>[];
}

const readByIndex = async (
  ctx: QueryCtx,
  table: keyof typeof COPIED_BY_INDEX,
  userId: string,
  cursor: string | null,
  numItems: number
): Promise<Page> => {
  const { field, index }: IndexSource = COPIED_BY_INDEX[table];
  // The table and index are only known at run time here;
  // `__tests__/accountCopy.test.ts` checks each index starts with its field.
  const page = await ctx.db
    .query(table)
    .withIndex(index as never, (q) =>
      (q as unknown as { eq: (key: string, value: string) => never }).eq(
        field,
        userId
      )
    )
    .paginate({ cursor, numItems });
  return { docs: page.page, cursor: page.isDone ? null : page.continueCursor };
};

const readChildren = async <Child>(
  parents: { _id: string }[],
  read: (parentId: string) => Promise<{ rows: Child[]; truncated: boolean }>
): Promise<Child[]> => {
  const children: Child[] = [];
  for (const parent of parents) {
    const { rows, truncated } = await read(parent._id);
    if (truncated) {
      throw new Error(`account_copy_too_many_children:${parent._id}`);
    }
    children.push(...rows);
  }
  return children;
};

const readByParent = async (
  ctx: QueryCtx,
  table: (typeof COPIED_BY_PARENT)[number],
  userId: string,
  cursor: string | null,
  numItems: number
): Promise<Page> => {
  if (table === "folderCardCounts") {
    const folders = await ctx.db
      .query("folders")
      .withIndex("by_userId_and_createdAt", (q) => q.eq("userId", userId))
      .paginate({ cursor, numItems });
    const docs: Doc<"folderCardCounts">[] = await readChildren(
      folders.page,
      (folderId) =>
        readBounded(
          ctx.db
            .query("folderCardCounts")
            .withIndex("by_folderId_and_shard", (q) =>
              q.eq("folderId", folderId as Doc<"folders">["_id"])
            ),
          MAX_ROWS_PER_PARENT
        )
    );
    return {
      docs,
      cursor: folders.isDone ? null : folders.continueCursor,
    };
  }
  const cards = await ctx.db
    .query("cards")
    .withIndex("by_created", (q) => q.eq("userId", userId))
    .paginate({ cursor, numItems });
  const docs: Doc<"cardSearchTagSyncStates">[] = await readChildren(
    cards.page,
    (cardId) =>
      readBounded(
        ctx.db
          .query("cardSearchTagSyncStates")
          .withIndex("by_cardId", (q) =>
            q.eq("cardId", cardId as Doc<"cards">["_id"])
          ),
        MAX_ROWS_PER_PARENT
      )
  );
  return { docs, cursor: cards.isDone ? null : cards.continueCursor };
};

// A user has one Polar customer and a handful of subscriptions, and Polar's
// catalog a handful of products, so each is one page; Polar's queries leave
// out `_id` and `_creationTime`. API keys come a page at a time, as stored
// (hashes included: teak-api checks keys against them), through the query
// Teak's patch adds to the component (patches/@vllnt%2Fconvex-api-keys*).
const readFromComponent = async (
  ctx: QueryCtx,
  table: (typeof COPIED_FROM_COMPONENTS)[number],
  userId: string,
  cursor: string | null,
  numItems: number
): Promise<Page> => {
  if (table === "apiKeys:apiKeys") {
    return await ctx.runQuery(components.apiKeys.queries.exportOwnerKeys, {
      ownerId: userId,
      cursor,
      numItems,
    });
  }
  if (table === "polar:products") {
    return {
      docs: await ctx.runQuery(components.polar.lib.listProducts, {
        includeArchived: true,
      }),
      cursor: null,
    };
  }
  if (table === "polar:customers") {
    const customer = await ctx.runQuery(
      components.polar.lib.getCustomerByUserId,
      { userId }
    );
    return { docs: customer ? [customer] : [], cursor: null };
  }
  const subscriptions = await ctx.runQuery(
    components.polar.lib.listAllUserSubscriptions,
    { userId }
  );
  return {
    docs: subscriptions.map(({ product: _product, ...subscription }) => ({
      ...subscription,
    })),
    cursor: null,
  };
};

const INDEXED_TABLES = Object.keys(
  COPIED_BY_INDEX
) as (keyof typeof COPIED_BY_INDEX)[];

const isOneOf = <T extends string>(
  values: readonly T[],
  value: string
): value is T => (values as readonly string[]).includes(value);

/**
 * One page of one user's rows in one table, as stored. `cursor` is null on
 * the first call and in the answer once the table is done. A page of
 * parent-read rows holds the children of `numItems` parents.
 */
export const readPage = internalQuery({
  args: {
    table: v.string(),
    userId: v.string(),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.object({
    docs: v.array(v.any()),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { table, userId, cursor, numItems }): Promise<Page> => {
    if (
      !(
        userId &&
        Number.isInteger(numItems) &&
        numItems > 0 &&
        numItems <= ACCOUNT_COPY_MAX_PAGE
      )
    ) {
      throw new Error("account_copy_invalid_page");
    }
    if (isOneOf(INDEXED_TABLES, table)) {
      return await readByIndex(ctx, table, userId, cursor, numItems);
    }
    if (isOneOf(COPIED_BY_PARENT, table)) {
      return await readByParent(ctx, table, userId, cursor, numItems);
    }
    if (isOneOf(COPIED_FROM_COMPONENTS, table)) {
      return await readFromComponent(ctx, table, userId, cursor, numItems);
    }
    throw new Error(`account_copy_unknown_table:${table}`);
  },
});
