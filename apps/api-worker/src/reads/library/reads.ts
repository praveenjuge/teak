import { z } from "zod";
import { type AppReads, appRead, convexId } from "../appApi";
import {
  findRuleRun,
  folderSummary,
  getOwnFolder,
  listFolders,
} from "./folders";
import { listCardHighlights } from "./highlights";
import { previewFolderRule } from "./rulePreview";
import { getLatestTagOperation, getTagOperation, listTagSummary } from "./tags";

// The library's reads: folders and their rules, tags and tag operations,
// and a card's highlights. Each answers what its Convex function answers,
// and `[]` or null when no one is signed in, as Convex's `sessionQuery`.

export const LIBRARY_READS: AppReads = {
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
    z.strictObject({ folderId: convexId(), runId: convexId() }),
    (ctx, { folderId, runId }) =>
      ctx.teakUserId ? findRuleRun(ctx, folderId, runId) : null
  ),

  "folders:previewFolderRule": appRead(
    z.strictObject({ query: z.string() }),
    (ctx, { query }) => (ctx.teakUserId ? previewFolderRule(ctx, query) : null)
  ),

  "tags:listTagSummary": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? listTagSummary(ctx) : null
  ),

  "tags:getTagOperation": appRead(
    z.strictObject({ operationId: z.string() }),
    (ctx, { operationId }) =>
      ctx.teakUserId ? getTagOperation(ctx, operationId) : null
  ),

  "tags:getLatestTagOperation": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? getLatestTagOperation(ctx, ctx.teakUserId) : null
  ),

  "highlight/highlights:listForCard": appRead(
    z.strictObject({ cardId: convexId() }),
    (ctx, { cardId }) =>
      ctx.teakUserId ? (listCardHighlights(ctx, cardId) ?? []) : []
  ),
};
