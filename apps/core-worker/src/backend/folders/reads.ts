import { Effect, Schema } from "effect";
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
  "folders:listFolders": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      return ctx.teakUserId ? yield* listFolders(ctx) : [];
    })
  ),

  "folders:getFolder": appRead(
    Schema.Struct({ folderId: Schema.String }),
    Effect.fnUntraced(function* (ctx, { folderId }) {
      if (!ctx.teakUserId) {
        return null;
      }
      const folder = yield* getOwnFolder(ctx, folderId);
      return folder ? yield* folderSummary(ctx, folder) : null;
    })
  ),

  "folders:getFolderRuleRun": appRead(
    Schema.Struct({ folderId: DocumentId, runId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { folderId, runId }) {
      return ctx.teakUserId ? yield* findRuleRun(ctx, folderId, runId) : null;
    })
  ),

  "folders:previewFolderRule": appRead(
    Schema.Struct({ query: Schema.String }),
    Effect.fnUntraced(function* (ctx, { query }) {
      return ctx.teakUserId ? yield* previewFolderRule(ctx, query) : null;
    })
  ),
};
