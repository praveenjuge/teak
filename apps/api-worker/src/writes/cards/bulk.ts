import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardChangeSource } from "@teak/convex/shared/analytics";
import {
  type BulkCardAction,
  MAX_BULK_CARD_IDS,
} from "@teak/convex/shared/bulkCardActions";
import {
  explainInvalidCardTags,
  MAX_BULK_TAGS,
  normalizeTagList,
} from "@teak/convex/shared/tags";
import { cards } from "../../vault/schema";
import { errorCode, refuse, type WriteContext } from "../context";
import {
  applyFolderMembership,
  type FolderMembershipAction,
  folderNotFound,
  onlyAddsToTarget,
  requireFolderForUser,
  smartFolderMembership,
} from "./folderMembership";
import {
  type CardFieldEdit,
  updateCardField,
  updateCardFields,
} from "./updateCard";

// `card/bulkActions.ts`: one action on many cards (`bulkUpdateCards`). Each
// card runs in a savepoint of its own: one that fails is rolled back and
// reported, and the rest still change.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;

const isTagAction = (
  action: BulkCardAction
): action is "addTags" | "removeTags" =>
  action === "addTags" || action === "removeTags";

const FOLDER_ACTIONS: Partial<Record<BulkCardAction, FolderMembershipAction>> =
  {
    addToFolder: "add",
    removeFromFolder: "remove",
    moveToFolder: "move",
  };

/** `normalizeBulkTags`. */
export const normalizeBulkTags = (
  tags: readonly string[] | undefined,
  action: "addTags" | "removeTags" = "addTags"
) => {
  const normalized = normalizeTagList(tags ?? []);
  if (normalized.length === 0) {
    throw refuse("INVALID_INPUT", "Name at least one tag");
  }
  if (normalized.length > MAX_BULK_TAGS) {
    throw refuse(
      "INVALID_INPUT",
      `Name at most ${MAX_BULK_TAGS} tags at a time`
    );
  }
  const tagError =
    action === "addTags" ? explainInvalidCardTags(normalized) : null;
  if (tagError) {
    throw refuse("INVALID_INPUT", tagError);
  }
  return normalized;
};

const tagEdits = (
  card: CardDoc,
  action: "addTags" | "removeTags",
  tags: readonly string[]
): CardFieldEdit[] => {
  const current = card.tags ?? [];
  const has = (list: readonly string[], tag: string) =>
    list.some((item) => item.toLowerCase() === tag.toLowerCase());
  if (action === "addTags") {
    const added = tags.filter((tag) => !has(current, tag));
    return added.length > 0
      ? [{ field: "tags", value: [...current, ...added] }]
      : [];
  }
  const edits: CardFieldEdit[] = [];
  const kept = current.filter((tag) => !has(tags, tag));
  if (kept.length !== current.length) {
    edits.push({ field: "tags", value: kept });
  }
  for (const aiTag of card.aiTags ?? []) {
    if (has(tags, aiTag)) {
      edits.push({ field: "removeAiTag", tagToRemove: aiTag });
    }
  }
  return edits;
};

/** `applyCardAction`: one bulk action on one card. */
export const applyCardAction = (
  ctx: WriteContext,
  {
    cardId,
    action,
    tags = [],
    folder,
    fromFolder,
    source = "app",
  }: {
    action: BulkCardAction;
    cardId: string;
    folder?: FolderDoc;
    fromFolder?: FolderDoc;
    source?: CardChangeSource;
    tags?: readonly string[];
  }
): void => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId) {
    throw refuse("NOT_FOUND", "Card not found");
  }

  switch (action) {
    case "favorite":
    case "unfavorite": {
      const isFavorited = action === "favorite";
      if ((card.isFavorited === true) !== isFavorited) {
        updateCardField(ctx, {
          cardId,
          field: "isFavorited",
          value: isFavorited,
        });
      }
      return;
    }
    case "archive":
    case "unarchive":
      updateCardField(ctx, { cardId, field: action }, { source });
      return;
    case "delete":
    case "restore":
      if ((card.isDeleted === true) !== (action === "delete")) {
        updateCardField(ctx, { cardId, field: action }, { source });
      }
      return;
    case "addTags":
    case "removeTags": {
      const edits = tagEdits(card, action, tags);
      if (edits.length > 0) {
        updateCardFields(ctx, cardId, edits);
      }
      return;
    }
    case "addToFolder":
    case "removeFromFolder":
    case "moveToFolder": {
      if (!folder) {
        throw refuse("INVALID_INPUT", "Choose a folder");
      }
      if (
        folder.userId !== ctx.teakUserId ||
        (fromFolder && fromFolder.userId !== ctx.teakUserId)
      ) {
        throw folderNotFound();
      }
      applyFolderMembership(ctx, {
        action: FOLDER_ACTIONS[action] as FolderMembershipAction,
        cardId,
        folderId: folder._id,
        fromFolderId: fromFolder?._id,
      });
      return;
    }
    default:
      throw new Error(`Unsupported bulk action: ${action satisfies never}`);
  }
};

/**
 * A card's error code. Anything that isn't a refusal is a bug, logged before
 * the rest carry on (`bulkFailureCode`).
 */
const bulkFailureCode = (error: unknown, action: BulkCardAction): string => {
  const code = errorCode(error);
  if (code) {
    return code;
  }
  console.error("[bulkActions] a card failed unexpectedly", {
    action,
    error: error instanceof Error ? error.message : String(error),
  });
  return "INTERNAL";
};

/** `applyBulkCardAction`. */
export const applyBulkCardAction = (
  ctx: WriteContext,
  args: {
    action: BulkCardAction;
    cardIds: readonly string[];
    folderId?: string;
    fromFolderId?: string;
    tags?: readonly string[];
  }
) => {
  const cardIds = Array.from(new Set(args.cardIds));
  if (cardIds.length === 0) {
    throw refuse("INVALID_INPUT", "Choose at least one card");
  }
  if (cardIds.length > MAX_BULK_CARD_IDS) {
    throw refuse(
      "INVALID_INPUT",
      `Change at most ${MAX_BULK_CARD_IDS} cards at a time`
    );
  }
  const tags = isTagAction(args.action)
    ? normalizeBulkTags(args.tags, args.action)
    : undefined;
  const isFolderAction = FOLDER_ACTIONS[args.action] !== undefined;
  if (isFolderAction && !args.folderId) {
    throw refuse("INVALID_INPUT", "Choose a folder");
  }
  const folder =
    isFolderAction && args.folderId
      ? requireFolderForUser(ctx, args.folderId)
      : undefined;
  if (folder?.kind === "smart") {
    throw smartFolderMembership();
  }
  const fromFolder =
    args.action === "moveToFolder" && args.fromFolderId
      ? requireFolderForUser(ctx, args.fromFolderId)
      : undefined;
  const action =
    args.action === "moveToFolder" && onlyAddsToTarget(fromFolder)
      ? "addToFolder"
      : args.action;

  const updatedIds: string[] = [];
  const failures: { cardId: string; code: string }[] = [];
  for (const cardId of cardIds) {
    try {
      ctx.savepoint(() =>
        applyCardAction(ctx, {
          cardId,
          action,
          tags,
          folder,
          fromFolder: action === "moveToFolder" ? fromFolder : undefined,
        })
      );
      updatedIds.push(cardId);
    } catch (error) {
      failures.push({ cardId, code: bulkFailureCode(error, action) });
    }
  }
  return {
    updatedIds,
    failedIds: failures.map(({ cardId }) => cardId),
    ...(failures.length > 0 ? { failures } : {}),
  };
};
