import { FOLDER_COLORS } from "@teak/shared/folders";
import { z } from "zod";
import {
  requireFolderForUser,
  setCardFolders,
} from "../cards/folderMembership";
import { documentId } from "../reads/appApi";
import { type AppWrites, appWrite } from "../writes/appWrite";
import {
  createFolder,
  deleteFolder,
  restoreFolder,
  updateFolder,
} from "./folders";
import { applyFolderMembershipToCards } from "./membership";
import { undoFolderRuleRun } from "./rules";

// The app API's folders mutations in the backend (`folders.ts`), each with a
// strict schema for its arguments.

/** `folderColorValidator`. */
const folderColor = z.enum(FOLDER_COLORS);

/** `folderRuleArgs`. */
const folderRuleArgs = {
  autoTags: z.array(z.string()).optional(),
  autoFileQuery: z.string().nullable().optional(),
  autoFileEnabled: z.boolean().optional(),
};

const folderCards = z.strictObject({
  folderId: documentId(),
  cardIds: z.array(documentId()),
});

export const FOLDER_APP_WRITES: AppWrites = {
  "folders:createFolder": appWrite(
    z.strictObject({
      name: z.string(),
      color: folderColor.optional(),
      kind: z.enum(["manual", "smart"]).optional(),
      query: z.string().optional(),
      ...folderRuleArgs,
    }),
    (ctx, args) => createFolder(ctx, args)
  ),
  "folders:updateFolder": appWrite(
    z.strictObject({
      folderId: z.string(),
      name: z.string().optional(),
      color: folderColor.nullable().optional(),
      query: z.string().optional(),
      ...folderRuleArgs,
    }),
    (ctx, args) => updateFolder(ctx, args)
  ),
  "folders:deleteFolder": appWrite(
    z.strictObject({ folderId: z.string() }),
    (ctx, { folderId }) => deleteFolder(ctx, folderId)
  ),
  "folders:restoreFolder": appWrite(
    z.strictObject({ folderId: documentId() }),
    (ctx, { folderId }) => restoreFolder(ctx, folderId)
  ),
  "folders:addCardsToFolder": appWrite(folderCards, (ctx, args) =>
    applyFolderMembershipToCards(ctx, { ...args, action: "add" })
  ),
  "folders:removeCardsFromFolder": appWrite(folderCards, (ctx, args) =>
    applyFolderMembershipToCards(ctx, { ...args, action: "remove" })
  ),
  "folders:setCardFolders": appWrite(
    z.strictObject({ cardId: documentId(), folderIds: z.array(documentId()) }),
    (ctx, { cardId, folderIds }) => setCardFolders(ctx, cardId, folderIds)
  ),
  "folders:undoFolderRuleRun": appWrite(
    z.strictObject({ folderId: documentId(), runId: documentId() }),
    (ctx, { folderId, runId }) => {
      requireFolderForUser(ctx, folderId);
      return undoFolderRuleRun(ctx, folderId, runId);
    }
  ),
};
