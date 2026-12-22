import { Effect, Layer, Schema } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import { StoreService } from "@/lib/appStore/ui";
import { cardFileFormat } from "@/lib/cardTypes";
import { prefetchCardModalMedia } from "@/lib/prefetchCardMedia";
import { cardQueries } from "@/lib/queries/cards";
import { forgetUpload } from "@/lib/upload/pendingUploads";
import { retryUpload } from "@/lib/upload/uploads";
import { preloadOpenCard } from "../card-modal/loadOpenCard";
import {
  previewsAsText,
  requestFileTextPreview,
  textPreviewKey,
} from "../card-previews/fileTextPreviewCache";
import { preloadMarkdownTextEditor } from "../text-editor/richEditorLater";
import { TileCard } from "./CardTile";
import { CopyCard, OpenCardLink, RefreshCard } from "./cardItemCommands";

const card = { card: TileCard };

/**
 * Gets ready for a card to open: its dialog and picture, and with `detail`
 * everything it reads from the server.
 */
export class WarmCard extends Command.Service<WarmCard>()("cards/Warm", {
  args: { ...card, detail: Schema.Boolean },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      StoreService,
      (store) =>
        ({ card: { fileUrl, ...rest }, detail }) => {
          const { id, type } = rest;
          const asText =
            type === "document" &&
            fileUrl &&
            previewsAsText(cardFileFormat(rest));
          return Effect.all(
            [
              preloadOpenCard,
              Effect.sync(() => prefetchCardModalMedia({ ...rest, fileUrl })),
              asText
                ? Effect.ignore(
                    requestFileTextPreview({
                      cacheKey: textPreviewKey({ cardId: id, fileUrl }),
                      fileUrl,
                    })
                  )
                : Effect.void,
              detail
                ? Effect.ignore(store.prefetch(cardQueries.byUrlId({ id })))
                : Effect.void,
              detail && type === "text"
                ? Effect.ignore(preloadMarkdownTextEditor)
                : Effect.void,
            ],
            { concurrency: "unbounded", discard: true }
          );
        }
    )
  );
}

export class RetryUpload extends Command.Service<RetryUpload>()(
  "cards/RetryUpload",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) =>
        ({ cardId }) =>
          Effect.provideContext(retryUpload(cardId), context)
    )
  );
}

export class RemoveUpload extends Command.Service<RemoveUpload>()(
  "cards/RemoveUpload",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) =>
        ({ cardId }) =>
          Effect.provideContext(forgetUpload(cardId), context)
    )
  );
}

export const cardCommands = Layer.mergeAll(
  CopyCard.layer,
  OpenCardLink.layer,
  RefreshCard.layer,
  WarmCard.layer,
  RetryUpload.layer,
  RemoveUpload.layer
);
