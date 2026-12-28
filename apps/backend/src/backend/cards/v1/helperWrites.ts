import { parseFilesImagePath } from "@teak/shared/files/images";
import { Effect, Result } from "effect";
import { readText, settings } from "../../../services/config";
import { refreshCardMediaUrl } from "../../../workflows/cardProcessing/vault/reprocess";
import { checkCardLinkForOpen } from "../../background/links/linkCheck";
import { startLinkPaste } from "../../background/links/pasteLinks";
import type { ReadEnv } from "../../reads/context";
import { V1Error, v1Json } from "../../reads/v1/envelope";
import { ok } from "../../reads/v1/shape";
import {
  requestRelevanceScores,
  requestSemanticResults,
} from "../../search/actions";
import { undoThumbnailChange } from "../../uploads/thumbnails";
import { accountOf, inVault, type V1Writes } from "../../writes/v1/call";
import { emptyTrash } from "../deleteCard";
import { libraryAppArgs } from "./cardLibrary";
import { dealRevisitDeck, recordCardRevisited } from "./revisit";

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

export const CARD_HELPER_V1_WRITES: V1Writes = {
  dealRevisitDeck,
  recordCardRevisited,
  emptyTrash: (call) => Effect.map(inVault(call, emptyTrash), ok),
  refreshCardMediaUrl: Effect.fn("v1.refreshCardMediaUrl")(function* (call) {
    const { key, rendition, url } = call.body;
    const fromUrl = url ? yield* mediaKeyOf(call.read.env, url) : undefined;
    return ok(
      yield* refreshCardMediaUrl(accountOf(call), {
        cardId: call.params.cardId,
        key: key ?? fromUrl?.key ?? "",
        rendition: rendition ?? fromUrl?.rendition,
      })
    );
  }),
  requestLibraryMeaning: (call) =>
    Effect.map(
      requestSemanticResults(accountOf(call), {
        folderId: call.body.folder || undefined,
        folderQuery: call.body.folderQuery,
        searchQuery: call.body.q,
      }),
      ok
    ),
  requestLibraryRelevance: (call) =>
    Effect.map(
      requestRelevanceScores(accountOf(call), libraryAppArgs(call.body)),
      ok
    ),
  undoCardThumbnail: (call) =>
    Effect.map(
      inVault(call, (ctx) =>
        undoThumbnailChange(ctx, { ...call.body, cardId: call.params.cardId })
      ),
      ok
    ),
  checkCardLink: (call) =>
    Effect.map(checkCardLinkForOpen(accountOf(call), call.params), ok),
  startLinkPaste: (call) =>
    Effect.map(
      inVault(call, (ctx) => startLinkPaste(ctx, call.body.urls)),
      ({ jobId }) => v1Json(202, { id: jobId })
    ),
};
