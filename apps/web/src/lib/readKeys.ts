import type { QueryKey } from "./appStore/store";

/**
 * What each read shows, as `Reactivity` keys (`effect/reactivity`): a write
 * or a live change invalidates the keys it touched, and only the reads that
 * show one of them read again (`AppStore.invalidateKeys`).
 *
 * A vault table's name is a key, so a live change's `tables` invalidate
 * the reads built on them as they come. The other keys are things a card
 * write changes beyond the card itself.
 */
export const ReadKey = {
  /** Cards outside Trash, and whether one more can be saved (`getMe`). */
  cardCount: "card_count",
  /** Links between cards: backlinks, link targets, a link's check. */
  cardLinks: "card_links",
  folders: "folders",
  folderCards: "folder_cards",
  /** What a folder's rules pick, which follows the folders. */
  folderRules: "folder_rules",
  /** Whether a view holds hidden cards. */
  hidden: "hidden",
  /** The tags on cards and the tag list built from them. */
  tags: "tags",
  /** The sites saved links come from. */
  topSites: "top_sites",
  trash: "trash",
} as const;

export type ReadKey = (typeof ReadKey)[keyof typeof ReadKey];

const K = ReadKey;

/** Keys by `/v1` operation; a read missing here has none. */
export const READ_KEYS: Readonly<Record<string, readonly string[]>> = {
  getCardLinkCheck: [K.cardLinks],
  getFolder: [K.folders, K.folderCards],
  getFolderRuleRun: ["folder_rule_runs"],
  getHiddenCards: [K.hidden],
  getLatestExport: ["export_jobs"],
  getLatestImport: ["import_jobs"],
  getLatestTagOperation: ["tag_operations"],
  getLinkPaste: ["link_paste_jobs"],
  getMe: [K.cardCount],
  getTagOperation: ["tag_operations"],
  getTagSummary: [K.tags, "tag_operations"],
  getTrashCount: [K.trash],
  listCardBacklinks: [K.cardLinks],
  listCardLinkTargets: [K.cardLinks],
  listFolders: [K.folders, K.folderCards],
  listHighlights: ["highlights"],
  listImportFailures: ["import_jobs"],
  listTopSites: [K.topSites],
  previewFolderRule: [K.folders, K.folderRules, "folder_rule_runs"],
};

export const readKeysOf = (
  queryKey: QueryKey
): readonly string[] | undefined =>
  queryKey[0] === "app" ? READ_KEYS[String(queryKey[1])] : undefined;
