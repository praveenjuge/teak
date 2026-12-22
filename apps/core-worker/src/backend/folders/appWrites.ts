import { FOLDER_COLORS } from "@teak/shared/folders";
import { Effect, Schema } from "effect";
import {
  requireFolderForUser,
  setCardFolders,
} from "../cards/folderMembership";
import { DocumentId } from "../reads/appApi";
import { type AppWrites, appWrite } from "../writes/appWrite";
import {
  createFolder,
  deleteFolder,
  restoreFolder,
  updateFolder,
} from "./folders";
import { applyFolderMembershipToCards } from "./membership";
import { undoFolderRuleRun } from "./rules";

const folderColor = Schema.Literals(FOLDER_COLORS);

const folderRuleArgs = {
  autoTags: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
  autoFileQuery: Schema.optional(Schema.NullOr(Schema.String)),
  autoFileEnabled: Schema.optional(Schema.Boolean),
};

const folderCards = Schema.Struct({
  folderId: DocumentId,
  cardIds: Schema.mutable(Schema.Array(DocumentId)),
});

export const FOLDER_APP_WRITES: AppWrites = {
  "folders:createFolder": appWrite(
    Schema.Struct({
      name: Schema.String,
      color: folderColor.pipe(Schema.optional),
      kind: Schema.Literals(["manual", "smart"]).pipe(Schema.optional),
      query: Schema.optional(Schema.String),
      ...folderRuleArgs,
    }),
    (ctx, args) => createFolder(ctx, args)
  ),
  "folders:updateFolder": appWrite(
    Schema.Struct({
      folderId: Schema.String,
      name: Schema.optional(Schema.String),
      color: Schema.optional(Schema.NullOr(folderColor)),
      query: Schema.optional(Schema.String),
      ...folderRuleArgs,
    }),
    (ctx, args) => updateFolder(ctx, args)
  ),
  "folders:deleteFolder": appWrite(
    Schema.Struct({ folderId: Schema.String }),
    (ctx, { folderId }) => deleteFolder(ctx, folderId)
  ),
  "folders:restoreFolder": appWrite(
    Schema.Struct({ folderId: DocumentId }),
    (ctx, { folderId }) => restoreFolder(ctx, folderId)
  ),
  "folders:addCardsToFolder": appWrite(folderCards, (ctx, args) =>
    applyFolderMembershipToCards(ctx, { ...args, action: "add" })
  ),
  "folders:removeCardsFromFolder": appWrite(folderCards, (ctx, args) =>
    applyFolderMembershipToCards(ctx, { ...args, action: "remove" })
  ),
  "folders:setCardFolders": appWrite(
    Schema.Struct({
      cardId: DocumentId,
      folderIds: Schema.mutable(Schema.Array(DocumentId)),
    }),
    (ctx, { cardId, folderIds }) => setCardFolders(ctx, cardId, folderIds)
  ),
  "folders:undoFolderRuleRun": appWrite(
    Schema.Struct({ folderId: DocumentId, runId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { folderId, runId }) {
      yield* requireFolderForUser(ctx, folderId);
      return yield* undoFolderRuleRun(ctx, folderId, runId);
    })
  ),
};
