import { z } from "zod";
import { type AppReads, appRead, documentId } from "../reads/appApi";
import {
  findRuleRun,
  folderSummary,
  getOwnFolder,
  listFolders,
} from "./queries";
import { previewFolderRule } from "./rulePreview";

// The app API's folder reads: folders and their rules. Each answers null
// or `[]` when no one is signed in.

export const FOLDER_READS: AppReads = {
  "folders:listFolders": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? listFolders(ctx) : []
  ),

  "folders:getFolder": appRead(
    z.strictObject({ folderId: z.string() }),
    (ctx, { folderId }) => {
      if (!ctx.teakUserId) {
        return null;
      }
      const folder = getOwnFolder(ctx, folderId);
      return folder ? folderSummary(ctx, folder) : null;
    }
  ),

  "folders:getFolderRuleRun": appRead(
    z.strictObject({ folderId: documentId(), runId: documentId() }),
    (ctx, { folderId, runId }) =>
      ctx.teakUserId ? findRuleRun(ctx, folderId, runId) : null
  ),

  "folders:previewFolderRule": appRead(
    z.strictObject({ query: z.string() }),
    (ctx, { query }) => (ctx.teakUserId ? previewFolderRule(ctx, query) : null)
  ),
};
