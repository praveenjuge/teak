import { Schema } from "effect";
import { type AppReads, appRead, DocumentId } from "../reads/appApi";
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
  "folders:listFolders": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? listFolders(ctx) : []
  ),

  "folders:getFolder": appRead(
    Schema.Struct({ folderId: Schema.String }),
    (ctx, { folderId }) => {
      if (!ctx.teakUserId) {
        return null;
      }
      const folder = getOwnFolder(ctx, folderId);
      return folder ? folderSummary(ctx, folder) : null;
    }
  ),

  "folders:getFolderRuleRun": appRead(
    Schema.Struct({ folderId: DocumentId, runId: DocumentId }),
    (ctx, { folderId, runId }) =>
      ctx.teakUserId ? findRuleRun(ctx, folderId, runId) : null
  ),

  "folders:previewFolderRule": appRead(
    Schema.Struct({ query: Schema.String }),
    (ctx, { query }) => (ctx.teakUserId ? previewFolderRule(ctx, query) : null)
  ),
};
