/** The most cards one bulk action changes; clients send more in chunks. */
export const MAX_BULK_CARD_IDS = 100;

/** What one bulk action does to every card it names. */
export const BULK_CARD_ACTIONS = [
  "favorite",
  "unfavorite",
  "archive",
  "unarchive",
  "addTags",
  "removeTags",
  "delete",
  "restore",
  "addToFolder",
  "removeFromFolder",
  "moveToFolder",
] as const;

export type BulkCardAction = (typeof BULK_CARD_ACTIONS)[number];
