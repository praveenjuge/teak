import { parsePublicApiBody } from "@teak/convex/shared/publicApiBodies";
import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import {
  serializeFolder,
  serializeFolderRuleRun,
} from "../../reads/library/v1";
import { V1Error } from "../../reads/v1/envelope";
import { requireFolderForUser } from "../cards/folderMembership";
import { runWrite } from "../run";
import type { V1Write, V1WriteCall } from "../v1/cards";
import { createFolder, deleteFolder, updateFolder } from "./folders";
import { changeFolderCards } from "./membership";
import { undoFolderRuleRun } from "./rules";

// The `/v1` folder writes on teak-api (`publicApi/http/folders.ts` and the
// mutations in `publicApi/folders.ts`), answered as Convex answers them.
// None takes an Idempotency-Key.

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

const folderIdOf = (call: V1WriteCall) => call.params.folderId;

/** POST /v1/folders. */
const createFolderV1: V1Write = async (call) => {
  const parsed = parsePublicApiBody("createFolder", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const folder = await runWrite(call.stores, call.prepare, (ctx) =>
    createFolder(ctx, parsed.body)
  );
  return { status: 201, body: serializeFolder(folder) };
};

/** PATCH /v1/folders/{folderId}. */
const updateFolderV1: V1Write = async (call) => {
  const parsed = parsePublicApiBody("updateFolder", call.body);
  if ("error" in parsed) {
    throw invalid(parsed.error);
  }
  const folder = await runWrite(call.stores, call.prepare, (ctx) =>
    updateFolder(ctx, { folderId: folderIdOf(call), ...parsed.body })
  );
  return { status: 200, body: serializeFolder(folder) };
};

/** DELETE /v1/folders/{folderId}. */
const deleteFolderV1: V1Write = async (call) => {
  await runWrite(call.stores, call.prepare, (ctx) =>
    deleteFolder(ctx, folderIdOf(call))
  );
  return { status: 204, body: null };
};

/** POST and DELETE /v1/folders/{folderId}/cards. */
const changeCards =
  (action: "add" | "remove"): V1Write =>
  async (call) => {
    const parsed = parsePublicApiBody(
      action === "add" ? "addCardsToFolder" : "removeCardsFromFolder",
      call.body
    );
    if ("error" in parsed) {
      throw invalid(parsed.error);
    }
    const result = await runWrite(call.stores, call.prepare, (ctx) =>
      changeFolderCards(ctx, {
        action,
        cardIds: parsed.body.cardIds,
        folderId: folderIdOf(call),
      })
    );
    return { status: 200, body: result };
  };

/** POST /v1/folders/{folderId}/rule-runs/{runId}/undo. */
const undoFolderRuleRunV1: V1Write = async (call) => {
  const run = await runWrite(call.stores, call.prepare, (ctx) => {
    const folderId = folderIdOf(call);
    requireFolderForUser(ctx, folderId);
    return undoFolderRuleRun(ctx, folderId, call.params.runId);
  });
  return { status: 200, body: serializeFolderRuleRun(run) };
};

// The `/v1` folders writes on teak-api.
export const FOLDER_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  {
    createFolder: createFolderV1,
    updateFolder: updateFolderV1,
    deleteFolder: deleteFolderV1,
    addCardsToFolder: changeCards("add"),
    removeCardsFromFolder: changeCards("remove"),
    undoFolderRuleRun: undoFolderRuleRunV1,
  };

/**
 * Each operation's message for an unexpected failure (its JSON 500). The
 * folder operations have none of their own: "The request failed".
 */
export const FOLDER_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {};
