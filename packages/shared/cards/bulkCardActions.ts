export const MAX_BULK_CARD_IDS = 100;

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
