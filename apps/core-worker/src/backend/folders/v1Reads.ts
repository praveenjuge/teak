import { Effect } from "effect";
import { type V1Reads, v1Json } from "../reads/v1/envelope";
import { isJobProcessing } from "../reads/v1/isProcessing";
import {
  type FolderRuleRunSummary,
  type FolderSummary,
  folderSummary,
  getOwnFolder,
  listFolders,
  requireOwnFolder,
  requireRuleRun,
} from "./queries";
import { previewFolderRule } from "./rulePreview";

// `/v1` folders and rule runs, as the handlers in `publicApi/http/folders.ts`
// answer them, with the public API's serializers
// (`publicApi/http/serializers.ts`).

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
  isProcessing: isJobProcessing(run.status),
  filedCount: run.filedCount,
  taggedCount: run.taggedCount,
  changedCount: run.changedCount,
  canUndo: run.canUndo,
  createdAt: run.createdAt,
  completedAt: run.completedAt ?? null,
});

const param = (
  call: { params: Readonly<Record<string, string>> },
  name: string
) => call.params[name] ?? "";

export const FOLDER_V1_READS: V1Reads = {
  previewFolderRule: Effect.fnUntraced(function* (ctx, call) {
    return v1Json(
      200,
      yield* previewFolderRule(ctx, call.query.get("q") ?? "")
    );
  }),

  listFolders: Effect.fnUntraced(function* (ctx) {
    return v1Json(200, {
      items: (yield* listFolders(ctx)).map(serializeFolder),
    });
  }),

  getFolder: Effect.fnUntraced(function* (ctx, call) {
    const folder = yield* getOwnFolder(ctx, param(call, "folderId"));
    return folder
      ? v1Json(200, serializeFolder(yield* folderSummary(ctx, folder)))
      : v1Json(404, { code: "NOT_FOUND", error: "Folder not found" });
  }),

  getFolderRuleRun: Effect.fnUntraced(function* (ctx, call) {
    const folderId = param(call, "folderId");
    yield* requireOwnFolder(ctx, folderId);
    return v1Json(
      200,
      serializeFolderRuleRun(
        yield* requireRuleRun(ctx, folderId, param(call, "runId"))
      )
    );
  }),
};
