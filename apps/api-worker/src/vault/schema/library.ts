import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { convexSystemFields, flag, json, whole } from "../../schema/columns";

// Folders, tags, counts, settings and search caches: the rest of a library.

/** Convex `folders`. */
export const folders = sqliteTable(
  "folders",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    color: text("color"),
    kind: text("kind").notNull(),
    query: text("query"),
    autoTags: json<string[]>("auto_tags"),
    autoFileQuery: text("auto_file_query"),
    autoFilePaused: flag("auto_file_paused"),
    hasRules: flag("has_rules"),
    ruleRunId: text("rule_run_id"),
    deletingAt: whole("deleting_at"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [
    index("folders_name_key").on(t.nameKey),
    index("folders_created_at").on(t.createdAt),
    index("folders_has_rules").on(t.hasRules),
  ]
);

/** Convex `folderCards`: a card in a manual folder. */
export const folderCards = sqliteTable(
  "folder_cards",
  {
    ...convexSystemFields(),
    folderId: text("folder_id").notNull(),
    cardId: text("card_id").notNull(),
    userId: text("user_id").notNull(),
    isDeleted: flag("is_deleted"),
    isArchived: flag("is_archived"),
    type: text("type").notNull(),
    cardCreatedAt: whole("card_created_at").notNull(),
    cardSavedAt: whole("card_saved_at").notNull(),
    addedAt: whole("added_at").notNull(),
  },
  (t) => [
    index("folder_cards_folder_deleted_archived_saved").on(
      t.folderId,
      t.isDeleted,
      t.isArchived,
      t.cardSavedAt
    ),
    index("folder_cards_folder_deleted_saved").on(
      t.folderId,
      t.isDeleted,
      t.cardSavedAt
    ),
    index("folder_cards_card_folder").on(t.cardId, t.folderId),
  ]
);

/** Convex `folderCardCounts`: a folder's card count, in shards. */
export const folderCardCounts = sqliteTable(
  "folder_card_counts",
  {
    ...convexSystemFields(),
    folderId: text("folder_id").notNull(),
    userId: text("user_id").notNull(),
    shard: whole("shard").notNull(),
    count: whole("count").notNull(),
  },
  (t) => [index("folder_card_counts_folder_shard").on(t.folderId, t.shard)]
);

/** Convex `folderRuleApplications`: what a folder's rules did to a card. */
export const folderRuleApplications = sqliteTable(
  "folder_rule_applications",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    folderId: text("folder_id").notNull(),
    filed: flag("filed"),
    tagKeys: json<string[]>("tag_keys").notNull(),
  },
  (t) => [
    index("folder_rule_applications_card_folder").on(t.cardId, t.folderId),
    index("folder_rule_applications_folder").on(t.folderId),
  ]
);

/** Convex `folderRuleRuns`: a pass of a folder's rules over the library. */
export const folderRuleRuns = sqliteTable(
  "folder_rule_runs",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    folderId: text("folder_id").notNull(),
    status: text("status").notNull(),
    phase: text("phase").notNull(),
    cursor: text("cursor"),
    filedCount: whole("filed_count").notNull(),
    taggedCount: whole("tagged_count").notNull(),
    changedCount: whole("changed_count"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    completedAt: whole("completed_at"),
    expiresAt: whole("expires_at").notNull(),
  },
  (t) => [
    index("folder_rule_runs_folder_created").on(t.folderId, t.createdAt),
    index("folder_rule_runs_expires_at").on(t.expiresAt),
  ]
);

/** Convex `folderRuleRunChanges`: what one rule run changed, for undo. */
export const folderRuleRunChanges = sqliteTable(
  "folder_rule_run_changes",
  {
    ...convexSystemFields(),
    runId: text("run_id").notNull(),
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    filed: flag("filed"),
    addedTags: json<string[]>("added_tags").notNull(),
  },
  (t) => [
    index("folder_rule_run_changes_run").on(t.runId),
    index("folder_rule_run_changes_card").on(t.cardId),
  ]
);

/** Convex `userTagSummaries`: the tag list, as last computed. */
export const userTagSummaries = sqliteTable("user_tag_summaries", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  items: json("items").notNull(),
  isComplete: flag("is_complete").notNull(),
  computedAt: whole("computed_at").notNull(),
  refreshingSince: whole("refreshing_since"),
});

/** Convex `userTagCounts`: how many cards carry each tag. */
export const userTagCounts = sqliteTable(
  "user_tag_counts",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    tag: text("tag").notNull(),
    count: whole("count").notNull(),
    label: text("label"),
    labelAt: whole("label_at"),
  },
  (t) => [index("user_tag_counts_tag").on(t.tag)]
);

/** Convex `tagCountDeltas`: tag count changes not yet folded in. */
export const tagCountDeltas = sqliteTable("tag_count_deltas", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  tag: text("tag").notNull(),
  delta: whole("delta").notNull(),
  label: text("label"),
  labelAt: whole("label_at"),
});

/** Convex `tagSummaryRefreshes`: when the tag summary is next rebuilt. */
export const tagSummaryRefreshes = sqliteTable("tag_summary_refreshes", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  dueAt: whole("due_at").notNull(),
});

/** Convex `tagOperations`: a rename, merge or delete across the library. */
export const tagOperations = sqliteTable(
  "tag_operations",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    from: text("from_tag").notNull(),
    to: text("to_tag"),
    status: text("status").notNull(),
    total: whole("total").notNull(),
    processed: whole("processed").notNull(),
    changed: whole("changed").notNull(),
    cursor: text("cursor"),
    pass: whole("pass"),
    passChanged: whole("pass_changed"),
    syncWaits: whole("sync_waits"),
    error: text("error"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    completedAt: whole("completed_at"),
  },
  (t) => [
    index("tag_operations_status").on(t.status),
    index("tag_operations_created_at").on(t.createdAt),
  ]
);

/** Convex `userCardUsage`: the active card count the free plan limits. */
export const userCardUsage = sqliteTable("user_card_usage", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  activeCardCount: whole("active_card_count").notNull(),
  isCountExact: flag("is_count_exact"),
  isSaturated: flag("is_saturated").notNull(),
  shardVersion: whole("shard_version"),
  shardedAt: whole("sharded_at"),
  updatedAt: whole("updated_at").notNull(),
});

/** Convex `userCardUsageShards`: the same count, in shards. */
export const userCardUsageShards = sqliteTable(
  "user_card_usage_shards",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    shard: whole("shard").notNull(),
    activeCardCount: whole("active_card_count").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [index("user_card_usage_shards_shard").on(t.shard)]
);

/** Convex `userPreferences`: display language. */
export const userPreferences = sqliteTable("user_preferences", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  locale: text("locale").notNull(),
  updatedAt: whole("updated_at").notNull(),
});

/** Convex `vaultSetups`: when the sample cards were first added. */
export const vaultSetups = sqliteTable("vault_setups", {
  ...convexSystemFields(),
  userId: text("user_id").notNull(),
  startedAt: whole("started_at").notNull(),
});

/** Convex `semanticSearchResults`: a search-by-meaning ranking, cached. */
export const semanticSearchResults = sqliteTable(
  "semantic_search_results",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    status: text("status"),
    ranking: json("ranking").notNull(),
    createdAt: whole("created_at").notNull(),
    expiresAt: whole("expires_at").notNull(),
  },
  (t) => [
    index("semantic_search_results_key").on(t.key),
    index("semantic_search_results_expires_at").on(t.expiresAt),
  ]
);

/** Convex `searchRelevanceResults`: a relevance ranking, cached. */
export const searchRelevanceResults = sqliteTable(
  "search_relevance_results",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    scores: json("scores").notNull(),
    createdAt: whole("created_at").notNull(),
    expiresAt: whole("expires_at").notNull(),
  },
  (t) => [
    index("search_relevance_results_key").on(t.key),
    index("search_relevance_results_expires_at").on(t.expiresAt),
  ]
);
