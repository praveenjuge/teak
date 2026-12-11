/**
 * What a bulk card item lacks for its operation, in the API's words. The
 * CLI checks items with this before sending them (`cards bulk --dry-run`),
 * and the API's bulk handler gives the same answers; the API still has the
 * last word on what only it can check (a card that doesn't exist, a URL it
 * won't fetch, tag rules).
 */
export const BULK_CARD_OPERATIONS = [
  "create",
  "update",
  "favorite",
  "delete",
  "archive",
  "unarchive",
  "addTags",
  "removeTags",
  "restore",
  "addToFolder",
  "removeFromFolder",
  "moveToFolder",
] as const;
export type BulkCardOperation = (typeof BULK_CARD_OPERATIONS)[number];

const nonEmptyString = (value: unknown) =>
  typeof value === "string" && value.trim() !== "";

/** The fields each item of these operations may carry, as POST and PATCH take. */
const ITEM_FIELDS: Partial<Record<BulkCardOperation, ReadonlySet<string>>> = {
  create: new Set([
    "content",
    "url",
    "notes",
    "tags",
    "cardType",
    "pageSnapshotKey",
    "sourceUrl",
    "sourceTitle",
  ]),
  update: new Set(["cardId", "content", "url", "notes", "tags"]),
  addToFolder: new Set(["cardId", "folderId"]),
  removeFromFolder: new Set(["cardId", "folderId"]),
  moveToFolder: new Set(["cardId", "folderId", "fromFolderId"]),
};

const FOLDER_OPERATIONS: ReadonlySet<BulkCardOperation> = new Set([
  "addToFolder",
  "removeFromFolder",
  "moveToFolder",
]);

/** The problem with one bulk item, or null when its shape is right. */
export const bulkItemProblem = (
  operation: BulkCardOperation,
  item: unknown
): string | null => {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return "Each bulk item must be an object";
  }
  const payload = item as Record<string, unknown>;
  const allowed = ITEM_FIELDS[operation];
  const unknownKey = allowed
    ? Object.keys(payload).find((key) => !allowed.has(key))
    : undefined;
  if (unknownKey !== undefined) {
    return `Unknown field \`${unknownKey}\``;
  }
  // A field of the wrong type fails the item, as POST and PATCH refuse it,
  // rather than being dropped while the rest of the item saves.
  if (allowed) {
    const wrongType = [...allowed].find(
      (key) =>
        key !== "cardId" &&
        key !== "tags" &&
        key !== "notes" &&
        payload[key] !== undefined &&
        typeof payload[key] !== "string"
    );
    if (wrongType !== undefined) {
      return `\`${wrongType}\` must be a string`;
    }
    if (
      payload.notes !== undefined &&
      payload.notes !== null &&
      typeof payload.notes !== "string"
    ) {
      return "`notes` must be a string or null";
    }
    if (
      payload.tags !== undefined &&
      !(
        Array.isArray(payload.tags) &&
        payload.tags.every((tag) => typeof tag === "string")
      )
    ) {
      return "`tags` must be an array of strings";
    }
  }
  if (operation === "create") {
    // Empty content is fine on an explicit text card.
    const content =
      typeof payload.content === "string" ? payload.content : undefined;
    const hasUrl = nonEmptyString(payload.url);
    const missing =
      (content === undefined && !hasUrl) ||
      (payload.cardType !== "text" && !hasUrl && !content?.trim());
    return missing ? "Each create item must include `content` or `url`" : null;
  }
  if (!nonEmptyString(payload.cardId)) {
    return "Each bulk item must include a valid `cardId`";
  }
  if (operation === "favorite" && typeof payload.isFavorited !== "boolean") {
    return "Each favorite item must include `isFavorited` as a boolean";
  }
  if (
    operation === "update" &&
    !(
      typeof payload.content === "string" ||
      typeof payload.url === "string" ||
      typeof payload.notes === "string" ||
      payload.notes === null ||
      Array.isArray(payload.tags)
    )
  ) {
    return "Each update item must include content, url, notes or tags";
  }
  if (
    (operation === "addTags" || operation === "removeTags") &&
    !(Array.isArray(payload.tags) && payload.tags.some(nonEmptyString))
  ) {
    return "Name at least one tag";
  }
  if (FOLDER_OPERATIONS.has(operation)) {
    if (!nonEmptyString(payload.folderId)) {
      return "Each folder item must include a valid `folderId`";
    }
    if (
      payload.fromFolderId !== undefined &&
      !(operation === "moveToFolder" && nonEmptyString(payload.fromFolderId))
    ) {
      return "Only a `moveToFolder` item takes `fromFolderId`, a folder ID";
    }
  }
  return null;
};
