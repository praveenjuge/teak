import { parsePublicApiBody } from "@teak/api/bodies";
import type { PublicApiOperationId } from "@teak/api/contract";
import { SetCardFoldersRequest } from "@teak/api/schemas/organizing";
import { Effect } from "effect";
import {
  requireFolderForUser,
  setCardFolders,
} from "../cards/folderMembership";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { decodeInput } from "../reads/v1/appBacked";
import { V1Error } from "../reads/v1/envelope";
import { vaultWrite } from "../writes/run";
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

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

const folderIdOf = (call: V1WriteCall) => call.params.folderId;

/** POST /v1/folders. */
const createFolderV1: V1Write = Effect.fn("v1.createFolder")(function* (call) {
  const parsed = parsePublicApiBody("createFolder", call.body);
  if ("error" in parsed) {
    return yield* Effect.fail(invalid(parsed.error));
  }
  const folder = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
    createFolder(ctx, parsed.body)
  );
  return { status: 201, body: serializeFolder(folder) };
});

/** PATCH /v1/folders/{folderId}. */
const updateFolderV1: V1Write = Effect.fn("v1.updateFolder")(function* (call) {
  const parsed = parsePublicApiBody("updateFolder", call.body);
  if ("error" in parsed) {
    return yield* Effect.fail(invalid(parsed.error));
  }
  const folder = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
    updateFolder(ctx, { folderId: folderIdOf(call), ...parsed.body })
  );
  return { status: 200, body: serializeFolder(folder) };
});

/** DELETE /v1/folders/{folderId}. */
const deleteFolderV1: V1Write = Effect.fn("v1.deleteFolder")(function* (call) {
  yield* vaultWrite(call.stores, call.prepare, (ctx) =>
    deleteFolder(ctx, folderIdOf(call))
  );
  return { status: 204, body: null };
});

/** POST and DELETE /v1/folders/{folderId}/cards. */
const changeCards = (action: "add" | "remove"): V1Write =>
  Effect.fn("v1.changeFolderCards")(function* (call) {
    const parsed = parsePublicApiBody(
      action === "add" ? "addCardsToFolder" : "removeCardsFromFolder",
      call.body
    );
    if ("error" in parsed) {
      return yield* Effect.fail(invalid(parsed.error));
    }
    const result = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      changeFolderCards(ctx, {
        action,
        cardIds: [...parsed.body.cardIds],
        folderId: folderIdOf(call),
      })
    );
    return { status: 200, body: result };
  });

/** POST /v1/folders/{folderId}/rule-runs/{runId}/undo. */
const undoFolderRuleRunV1: V1Write = Effect.fn("v1.undoFolderRuleRun")(
  function* (call) {
    const run = yield* vaultWrite(
      call.stores,
      call.prepare,
      Effect.fnUntraced(function* (ctx) {
        const folderId = folderIdOf(call);
        yield* requireFolderForUser(ctx, folderId);
        return yield* undoFolderRuleRun(ctx, folderId, call.params.runId);
      })
    );
    return { status: 200, body: serializeFolderRuleRun(run) };
  }
);

/** POST /v1/folders/{folderId}/restore (a Teak app's session only). */
const restoreFolderV1: V1Write = Effect.fn("v1.restoreFolder")(
  function* (call) {
    const folder = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      restoreFolder(ctx, folderIdOf(call))
    );
    return { status: 200, body: serializeFolder(folder) };
  }
);

/** PUT /v1/cards/{cardId}/folders (a Teak app's session only). */
const setCardFoldersV1: V1Write = Effect.fn("v1.setCardFolders")(
  function* (call) {
    const { folderIds } = yield* decodeInput(SetCardFoldersRequest, call.body);
    const next = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      setCardFolders(ctx, call.params.cardId, folderIds)
    );
    return { status: 200, body: { folderIds: next } };
  }
);

export const FOLDER_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  {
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
