import type { PublicApiOperationId } from "@teak/api/contract";
import {
  LibraryMeaningRequest,
  LibrarySearch,
  RefreshMediaUrlRequest,
  StartLinkPasteRequest,
  UndoThumbnailRequest,
} from "@teak/api/schemas/cardHelpers";
import { parseFilesImagePath } from "@teak/shared/files/images";
import { Effect, Result } from "effect";
import { readText, settings } from "../../../services/config";
import type { ReadEnv } from "../../reads/context";
import { decodeInput } from "../../reads/v1/appBacked";
import { V1Error, v1Json } from "../../reads/v1/envelope";
import { appBackedWrite } from "../../writes/v1/appBacked";
import { libraryAppArgs } from "./cardLibrary";
import { dealRevisitDeck, recordCardRevisited } from "./revisit";
import type { V1Write } from "./writes";

const unknownMediaUrl = () =>
  new V1Error(400, "INVALID_INPUT", "`url` is not one of Teak's file links");

/**
 * The storage key (and image size) a signed files link asks for: an image
 * link's path names both, and an object link is the key under `FILES_BASE`.
 * The handler still checks that the card owns the key.
 */
const mediaKeyOf = Effect.fnUntraced(function* (env: ReadEnv, url: string) {
  const parsed = URL.parse(url);
  const base = URL.parse(readText(env, settings.filesBase) ?? "");
  if (!(parsed && base) || parsed.origin !== base.origin) {
    return yield* Effect.fail(unknownMediaUrl());
  }
  const image = parseFilesImagePath(parsed.pathname);
  if (image) {
    return image;
  }
  const prefix = `${base.pathname.replace(/\/+$/, "")}/`;
  const keyResult = Result.try(() =>
    parsed.pathname.startsWith(prefix)
      ? decodeURIComponent(parsed.pathname.slice(prefix.length))
      : ""
  );
  if (Result.isFailure(keyResult)) {
    return yield* Effect.fail(unknownMediaUrl());
  }
  const key = keyResult.success;
  if (!key) {
    return yield* Effect.fail(unknownMediaUrl());
  }
  return { key, rendition: undefined };
});

export const CARD_HELPER_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = {
  dealRevisitDeck,
  recordCardRevisited,
  emptyTrash: appBackedWrite("cards:emptyTrash"),
  refreshCardMediaUrl: appBackedWrite("cards:refreshCardMediaUrl", {
    input: Effect.fnUntraced(function* (call) {
      const { url, ...body } = yield* decodeInput(
        RefreshMediaUrlRequest,
        call.body
      );
      const fromUrl = url ? yield* mediaKeyOf(call.read.env, url) : undefined;
      const rendition = body.rendition ?? fromUrl?.rendition;
      return {
        key: body.key ?? fromUrl?.key,
        ...(rendition ? { rendition } : {}),
        cardId: call.params.cardId,
      };
    }),
  }),
  requestLibraryMeaning: appBackedWrite(
    "search/semanticActions:requestSemanticResults",
    {
      input: Effect.fnUntraced(function* (call) {
        const body = yield* decodeInput(LibraryMeaningRequest, call.body);
        return {
          searchQuery: body.q,
          ...(body.folder ? { folderId: body.folder } : {}),
          ...(body.folderQuery === undefined
            ? {}
            : { folderQuery: body.folderQuery }),
        };
      }),
    }
  ),
  requestLibraryRelevance: appBackedWrite(
    "search/relevanceActions:requestRelevanceScores",
    {
      input: (call) =>
        Effect.map(decodeInput(LibrarySearch, call.body), libraryAppArgs),
    }
  ),
  undoCardThumbnail: appBackedWrite(
    "card/thumbnailOverride:undoThumbnailChange",
    {
      input: (call) =>
        Effect.map(decodeInput(UndoThumbnailRequest, call.body), (body) => ({
          ...body,
          cardId: call.params.cardId,
        })),
    }
  ),
  checkCardLink: appBackedWrite("card/linkCheck:checkCardLinkForOpen", {
    input: (call) => ({ cardId: call.params.cardId }),
  }),
  startLinkPaste: appBackedWrite("card/pasteLinks:startLinkPaste", {
    input: (call) => decodeInput(StartLinkPasteRequest, call.body),
    output: (result) =>
      v1Json(202, { id: (result as { jobId: string }).jobId }),
  }),
};
