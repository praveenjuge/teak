import type { CardChangeSource } from "@teak/shared/telemetry/analytics";
import {
  type BulkCardAction,
  MAX_BULK_CARD_IDS,
} from "@teak/shared/cards/bulkCardActions";
import {
  explainInvalidCardTags,
  MAX_BULK_TAGS,
  normalizeTagList,
} from "@teak/shared/cards/tags";
import { Effect, Result } from "effect";
import { log } from "../../services/logging";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import { outcomeOf } from "../vault/vaultSql";
import { errorCode, refuse, type WriteContext } from "../writes/context";
import {
  applyFolderMembership,
  type FolderMembershipAction,
  onlyAddsToTarget,
  requireFolderForUser,
  smartFolderMembership,
} from "./folderMembership";
import {
  type CardFieldEdit,
  updateCardField,
  updateCardFields,
} from "./updateCard";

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

export const normalizeBulkTags = Effect.fnUntraced(function* (
  tags: readonly string[] | undefined,
  action: "addTags" | "removeTags" = "addTags"
) {
  // Removing names tags as cards have them, `#` and all.
  const normalized = normalizeTagList(
    tags ?? [],
    action === "removeTags" ? (tags ?? []).map((tag) => tag.trim()) : []
  );
  if (normalized.length === 0) {
    return yield* Effect.fail(refuse("INVALID_INPUT", "Name at least one tag"));
  }
  if (normalized.length > MAX_BULK_TAGS) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", `Name at most ${MAX_BULK_TAGS} tags at a time`)
    );
  }
  const tagError =
    action === "addTags" ? explainInvalidCardTags(normalized) : null;
  if (tagError) {
    return yield* Effect.fail(refuse("INVALID_INPUT", tagError));
  }
  return normalized;
});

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

export const applyCardAction = Effect.fnUntraced(function* (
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
): Effect.fn.Return<void, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }

  switch (action) {
    case "favorite":
    case "unfavorite": {
      const isFavorited = action === "favorite";
      if ((card.isFavorited === true) !== isFavorited) {
        yield* updateCardField(ctx, {
          cardId,
          field: "isFavorited",
          value: isFavorited,
        });
      }
      return;
    }
    case "archive":
    case "unarchive":
      yield* updateCardField(ctx, { cardId, field: action }, { source });
      return;
    case "delete":
    case "restore":
      if ((card.isDeleted === true) !== (action === "delete")) {
        yield* updateCardField(ctx, { cardId, field: action }, { source });
      }
      return;
    case "addTags":
    case "removeTags": {
      const edits = tagEdits(card, action, tags);
      if (edits.length > 0) {
        yield* updateCardFields(ctx, cardId, edits);
      }
      return;
    }
    case "addToFolder":
    case "removeFromFolder":
    case "moveToFolder": {
      if (!folder) {
        return yield* Effect.fail(refuse("INVALID_INPUT", "Choose a folder"));
      }
      yield* applyFolderMembership(ctx, {
        action: FOLDER_ACTIONS[action] as FolderMembershipAction,
        cardId,
        folderId: folder.id,
        fromFolderId: fromFolder?.id,
      });
      return;
    }
    default:
      return yield* Effect.die(
        new Error(`Unsupported bulk action: ${action satisfies never}`)
      );
  }
});

/**
 * A card's error code. Anything that isn't a refusal is a bug, logged before
 * the rest carry on (`bulkFailureCode`).
 */
const bulkFailureCode = (error: unknown, action: BulkCardAction): string => {
  const code = errorCode(error);
  if (code) {
    return code;
  }
  log.error("[bulkActions] a card failed unexpectedly", {
    action,
    error: error instanceof Error ? error.message : String(error),
  });
  return "INTERNAL";
};

export const applyBulkCardAction = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    action: BulkCardAction;
    cardIds: readonly string[];
    folderId?: string;
    fromFolderId?: string;
    tags?: readonly string[];
  }
) {
  const cardIds = Array.from(new Set(args.cardIds));
  if (cardIds.length === 0) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", "Choose at least one card")
    );
  }
  if (cardIds.length > MAX_BULK_CARD_IDS) {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        `Change at most ${MAX_BULK_CARD_IDS} cards at a time`
      )
    );
  }
  const tags = isTagAction(args.action)
    ? yield* normalizeBulkTags(args.tags, args.action)
    : undefined;
  const isFolderAction = FOLDER_ACTIONS[args.action] !== undefined;
  if (isFolderAction && !args.folderId) {
    return yield* Effect.fail(refuse("INVALID_INPUT", "Choose a folder"));
  }
  const folder =
    isFolderAction && args.folderId
      ? yield* requireFolderForUser(ctx, args.folderId)
      : undefined;
  if (folder?.kind === "smart") {
    return yield* Effect.fail(smartFolderMembership());
  }
  const fromFolder =
    args.action === "moveToFolder" && args.fromFolderId
      ? yield* requireFolderForUser(ctx, args.fromFolderId)
      : undefined;
  const action =
    args.action === "moveToFolder" && onlyAddsToTarget(fromFolder)
      ? "addToFolder"
      : args.action;

  const updatedIds: string[] = [];
  const failures: { cardId: string; code: string }[] = [];
  for (const cardId of cardIds) {
    const attempted = yield* outcomeOf(
      Effect.gen(function* () {
        yield* ctx.savepoint(
          applyCardAction(ctx, {
            cardId,
            action,
            tags,
            folder,
            fromFolder: action === "moveToFolder" ? fromFolder : undefined,
          })
        );
        updatedIds.push(cardId);
      })
    );
    if (Result.isFailure(attempted)) {
      const error = attempted.failure;
      failures.push({ cardId, code: bulkFailureCode(error, action) });
    }
  }
  return {
    updatedIds,
    failedIds: failures.map(({ cardId }) => cardId),
    ...(failures.length > 0 ? { failures } : {}),
  };
});
