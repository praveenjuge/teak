import { ReadError } from "../appApi";
import { type V1Reads, v1Json } from "../v1/envelope";
import {
  type FolderRuleRunSummary,
  type FolderSummary,
  folderSummary,
  getOwnFolder,
  listFolders,
  requireOwnFolder,
  requireRuleRun,
} from "./folders";
import { listCardHighlights } from "./highlights";
import { previewFolderRule } from "./rulePreview";
import {
  getLatestTagOperation,
  getTagOperation,
  listTagSummary,
  listTags,
  type TagOperationSummary,
} from "./tags";

// `/v1` folders, tags, highlights, rule runs and tag operations, as the
// handlers in `publicApi/http/{folders,tags,highlights}.ts` answer them,
// with the public API's serializers (`publicApi/http/serializers.ts`).

export const serializeFolder = (folder: FolderSummary) => ({
  id: folder._id,
  name: folder.name,
  color: folder.color ?? null,
  kind: folder.kind,
  query: folder.kind === "smart" ? (folder.query ?? "") : null,
  cardCount: folder.kind === "smart" ? null : folder.activeCardCount,
  rules:
    folder.kind === "smart"
      ? null
      : (folder.rules ?? { autoTags: [], autoFile: null }),
  ruleRunId: folder.ruleRunId ?? null,
  createdAt: folder.createdAt,
  updatedAt: folder.updatedAt,
});

export const serializeFolderRuleRun = (run: FolderRuleRunSummary) => ({
  id: run._id,
  folderId: run.folderId,
  status: run.status,
  filedCount: run.filedCount,
  taggedCount: run.taggedCount,
  changedCount: run.changedCount,
  canUndo: run.canUndo,
  createdAt: run.createdAt,
  completedAt: run.completedAt ?? null,
});

export const serializeHighlight = (highlight: {
  _id: string;
  articleKey?: string;
  cardId: string;
  createdAt: number;
  end?: number;
  note?: string;
  prefix?: string;
  quote: string;
  source: string;
  start?: number;
  suffix?: string;
  unanchored?: boolean;
  updatedAt: number;
}) => ({
  anchored: highlight.unanchored !== true,
  articleKey: highlight.articleKey ?? null,
  cardId: highlight.cardId,
  createdAt: highlight.createdAt,
  end: highlight.end ?? null,
  id: highlight._id,
  note: highlight.note ?? null,
  prefix: highlight.prefix ?? null,
  quote: highlight.quote,
  source: highlight.source,
  start: highlight.start ?? null,
  suffix: highlight.suffix ?? null,
  updatedAt: highlight.updatedAt,
});

export const serializeTagOperation = (operation: TagOperationSummary) => ({
  id: operation._id,
  kind: operation.kind,
  from: operation.from,
  to: operation.to ?? null,
  status: operation.status,
  total: operation.total,
  processed: operation.processed,
  changed: operation.changed,
  error: operation.error ?? null,
  createdAt: operation.createdAt,
  updatedAt: operation.updatedAt,
  completedAt: operation.completedAt ?? null,
});

const notFound = (message: string) =>
  v1Json(404, { code: "NOT_FOUND", error: message });

const param = (
  call: { params: Readonly<Record<string, string>> },
  name: string
) => call.params[name] ?? "";

export const LIBRARY_V1_READS: V1Reads = {
  // A read answering from a partial live count can't build the first tag
  // summary itself; that is a write.
  listTags: (ctx) => {
    const { requestSummary: _requestSummary, ...listing } = listTags(ctx);
    return v1Json(200, listing);
  },

  // A Teak app's session only, with `isRefreshing` for the tag screen.
  getTagSummary: (ctx) =>
    v1Json(200, { summary: ctx.teakUserId ? listTagSummary(ctx) : null }),

  getLatestTagOperation: (ctx) => {
    const operation = ctx.teakUserId
      ? getLatestTagOperation(ctx, ctx.teakUserId)
      : null;
    return v1Json(200, {
      operation: operation ? serializeTagOperation(operation) : null,
    });
  },

  previewFolderRule: (ctx, call) =>
    v1Json(200, previewFolderRule(ctx, call.query.get("q") ?? "")),

  getTagOperation: (ctx, call) => {
    const operation = getTagOperation(ctx, param(call, "operationId"));
    return operation
      ? v1Json(200, serializeTagOperation(operation))
      : notFound("Tag operation not found");
  },

  listFolders: (ctx) =>
    v1Json(200, { items: listFolders(ctx).map(serializeFolder) }),

  getFolder: (ctx, call) => {
    const folder = getOwnFolder(ctx, param(call, "folderId"));
    return folder
      ? v1Json(200, serializeFolder(folderSummary(ctx, folder)))
      : notFound("Folder not found");
  },

  getFolderRuleRun: (ctx, call) => {
    const folderId = param(call, "folderId");
    requireOwnFolder(ctx, folderId);
    return v1Json(
      200,
      serializeFolderRuleRun(
        requireRuleRun(ctx, folderId, param(call, "runId"))
      )
    );
  },

  listHighlights: (ctx, call) => {
    const rows = listCardHighlights(ctx, param(call, "cardId"));
    if (!rows) {
      throw new ReadError({ code: "NOT_FOUND", message: "Card not found" });
    }
    return v1Json(200, { items: rows.map(serializeHighlight) });
  },
};
