import type { PublicApiOperationId } from "@teak/api/contract";
import { Effect } from "effect";
import {
  requireFolderForUser,
  setCardFolders,
} from "../cards/folderMembership";
import { inVault, type V1Write, type V1Writes } from "../writes/v1/call";
import {
  createFolder,
  deleteFolder,
  restoreFolder,
  updateFolder,
} from "./folders";
import { changeFolderCards } from "./membership";
import { undoFolderRuleRun } from "./rules";
import { serializeFolder, serializeFolderRuleRun } from "./v1Reads";

// The `/v1` folder writes in the backend (`publicApi/http/folders.ts` and the
// mutations in `publicApi/folders.ts`).
// None takes an Idempotency-Key.

/** POST /v1/folders. */
const createFolderV1: V1Write<"createFolder"> = Effect.fn("v1.createFolder")(
  function* (call) {
    const folder = yield* inVault(call, (ctx) => createFolder(ctx, call.body));
    return { status: 201, body: serializeFolder(folder) };
  }
);

/** PATCH /v1/folders/{folderId}. */
const updateFolderV1: V1Write<"updateFolder"> = Effect.fn("v1.updateFolder")(
  function* (call) {
    const folder = yield* inVault(call, (ctx) =>
      updateFolder(ctx, { folderId: call.params.folderId, ...call.body })
    );
    return { status: 200, body: serializeFolder(folder) };
  }
);

/** DELETE /v1/folders/{folderId}. */
const deleteFolderV1: V1Write<"deleteFolder"> = Effect.fn("v1.deleteFolder")(
  function* (call) {
    yield* inVault(call, (ctx) => deleteFolder(ctx, call.params.folderId));
    return { status: 204, body: null };
  }
);

/** POST and DELETE /v1/folders/{folderId}/cards. */
const changeCards = (
  action: "add" | "remove"
): V1Write<"addCardsToFolder" | "removeCardsFromFolder"> =>
  Effect.fn("v1.changeFolderCards")(function* (call) {
    const result = yield* inVault(call, (ctx) =>
      changeFolderCards(ctx, {
        action,
        cardIds: [...call.body.cardIds],
        folderId: call.params.folderId,
      })
    );
    return { status: 200, body: result };
  });

/** POST /v1/folders/{folderId}/rule-runs/{runId}/undo. */
const undoFolderRuleRunV1: V1Write<"undoFolderRuleRun"> = Effect.fn(
  "v1.undoFolderRuleRun"
)(function* (call) {
  const run = yield* inVault(
    call,
    Effect.fnUntraced(function* (ctx) {
      const folderId = call.params.folderId;
      yield* requireFolderForUser(ctx, folderId);
      return yield* undoFolderRuleRun(ctx, folderId, call.params.runId);
    })
  );
  return { status: 200, body: serializeFolderRuleRun(run) };
});

/** POST /v1/folders/{folderId}/restore (a Teak app's session only). */
const restoreFolderV1: V1Write<"restoreFolder"> = Effect.fn("v1.restoreFolder")(
  function* (call) {
    const folder = yield* inVault(call, (ctx) =>
      restoreFolder(ctx, call.params.folderId)
    );
    return { status: 200, body: serializeFolder(folder) };
  }
);

/** PUT /v1/cards/{cardId}/folders (a Teak app's session only). */
const setCardFoldersV1: V1Write<"setCardFolders"> = Effect.fn(
  "v1.setCardFolders"
)(function* (call) {
  const next = yield* inVault(call, (ctx) =>
    setCardFolders(ctx, call.params.cardId, call.body.folderIds)
  );
  return { status: 200, body: { folderIds: next } };
});

export const FOLDER_V1_WRITES: V1Writes = {
  createFolder: createFolderV1,
  updateFolder: updateFolderV1,
  deleteFolder: deleteFolderV1,
  addCardsToFolder: changeCards("add"),
  removeCardsFromFolder: changeCards("remove"),
  undoFolderRuleRun: undoFolderRuleRunV1,
  restoreFolder: restoreFolderV1,
  setCardFolders: setCardFoldersV1,
};

/**
 * Each operation's message for an unexpected failure (its JSON 500). The
 * folder operations have none of their own: "The request failed".
 */
export const FOLDER_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {};
