import { MAX_FOLDER_CARD_IDS } from "@teak/shared/folders";
import { Effect, Result } from "effect";
import {
  applyFolderMembership,
  type FolderMembershipAction,
  onlyAddsToTarget,
  requireFolderForUser,
  smartFolderMembership,
} from "../cards/folderMembership";
import type { ReadError } from "../reads/appApi";
import { isDocumentId } from "../reads/appApi";
import { outcomeOf } from "../vault/vaultSql";
import { errorCode, refuse, type WriteContext } from "../writes/context";

export interface FolderMembershipResult {
  failedIds: string[];
  folderLimitIds: string[];
  updatedIds: string[];
}

export const applyFolderMembershipToCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    action: FolderMembershipAction;
    cardIds: readonly string[];
    folderId: string;
    fromFolderId?: string;
  }
): Effect.fn.Return<FolderMembershipResult, ReadError> {
  const cardIds = Array.from(new Set(args.cardIds));
  if (cardIds.length === 0) {
    return yield* Effect.fail(
      refuse("INVALID_INPUT", "Choose at least one card")
    );
  }
  if (cardIds.length > MAX_FOLDER_CARD_IDS) {
    return yield* Effect.fail(
      refuse(
        "INVALID_INPUT",
        `Change at most ${MAX_FOLDER_CARD_IDS} cards at a time`
      )
    );
  }
  const folder = yield* requireFolderForUser(ctx, args.folderId);
  if (folder.kind === "smart") {
    return yield* Effect.fail(smartFolderMembership());
  }
  const fromFolder =
    args.action === "move" && args.fromFolderId
      ? yield* requireFolderForUser(ctx, args.fromFolderId)
      : undefined;
  const action =
    args.action === "move" && onlyAddsToTarget(fromFolder)
      ? "add"
      : args.action;

  const result: FolderMembershipResult = {
    updatedIds: [],
    failedIds: [],
    folderLimitIds: [],
  };
  for (const cardId of cardIds) {
    const attempted = yield* outcomeOf(
      Effect.gen(function* () {
        yield* ctx.savepoint(
          applyFolderMembership(ctx, {
            action,
            cardId,
            folderId: folder._id,
            fromFolderId: fromFolder?._id,
          })
        );
        result.updatedIds.push(cardId);
      })
    );
    if (Result.isFailure(attempted)) {
      const error = attempted.failure;
      result.failedIds.push(cardId);
      if (errorCode(error) === "FOLDER_LIMIT") {
        result.folderLimitIds.push(cardId);
      }
    }
  }
  return result;
});

/**
 * `changeFolderCardsForUser`: the API's add and remove, which take any
 * strings as card IDs. One that can't be an ID fails without being read.
 * The backend can't tell a card's ID from another table's, so a well-shaped ID
 * of something else fails in its place in the list.
 */
export const changeFolderCards = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: { action: "add" | "remove"; cardIds: string[]; folderId: string }
): Effect.fn.Return<FolderMembershipResult, ReadError> {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const id of args.cardIds) {
    (isDocumentId(id) ? valid : invalid).push(id);
  }
  if (valid.length === 0) {
    if ((yield* requireFolderForUser(ctx, args.folderId)).kind === "smart") {
      return yield* Effect.fail(smartFolderMembership());
    }
    return { updatedIds: [], failedIds: invalid, folderLimitIds: [] };
  }
  const result = yield* applyFolderMembershipToCards(ctx, {
    action: args.action,
    cardIds: valid,
    folderId: args.folderId,
  });
  return { ...result, failedIds: [...result.failedIds, ...invalid] };
});
