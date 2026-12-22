import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { copyCard } from "@/hooks/useCardClipboard";
import { v1Mutation } from "@/lib/appQueries";
import { StoreService, writer } from "@/lib/appStore/ui";
import { cardFileFormat } from "@/lib/cardTypes";
import { currentTranslations } from "@/lib/i18n";
import { openCardLink } from "@/lib/openCardLink";
import { prefetchCardModalMedia } from "@/lib/prefetchCardMedia";
import { cardQueries } from "@/lib/queries/cards";
import { getReprocessErrorMessage } from "@/lib/reprocessError";
import { pendingUploads } from "@/lib/upload/pendingUploads";
import { preloadCardModal } from "../card-modal/LazyCardModal";
import {
  prefetchFileTextPreview,
  previewsAsText,
  textPreviewKey,
} from "../card-previews/fileTextPreviewCache";
import { preloadMarkdownTextEditor } from "../text-editor/richEditorLater";
import { TileCard } from "./CardTile";

const card = { card: TileCard };

export class CopyCard extends Command.Service<CopyCard>()("cards/Copy", {
  args: card,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const t = yield* currentTranslations;
      return (args) =>
        copyCard(store, args.card, { t: t().t("hooks.clipboard") });
    })
  );
}

export class OpenCardLink extends Command.Service<OpenCardLink>()(
  "cards/OpenLink",
  { args: card }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.sync(() => {
      openCardLink(args.card);
    })
  );
}

/** Reads the card's page or file again, and says in a toast how it went. */
export class RefreshCard extends Command.Service<RefreshCard>()(
  "cards/Refresh",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const send = yield* writer(v1Mutation("refreshCard"));
      const t = yield* currentTranslations;
      return ({ cardId }) =>
        send({ params: { cardId } }).pipe(
          Effect.match({
            onSuccess: () => {
              toast.success(t().t("hooks.reprocess")("started"));
            },
            onFailure: (error) => {
              toast.error(
                getReprocessErrorMessage(
                  error,
                  t().t("lib.reprocess"),
                  t().t("errors")
                )
              );
            },
          })
        );
    })
  );
}

const loaded = (load: () => PromiseLike<unknown>) =>
  Effect.ignore(Effect.tryPromise(load));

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
              loaded(preloadCardModal),
              Effect.sync(() => prefetchCardModalMedia({ ...rest, fileUrl })),
              asText
                ? loaded(() =>
                    prefetchFileTextPreview({
                      cacheKey: textPreviewKey({ cardId: id, fileUrl }),
                      fileUrl,
                    })
                  )
                : Effect.void,
              detail
                ? Effect.ignore(store.prefetch(cardQueries.byUrlId({ id })))
                : Effect.void,
              detail && type === "text"
                ? loaded(preloadMarkdownTextEditor)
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
  static readonly layer = this.toLayer(({ cardId }) =>
    Effect.sync(() => pendingUploads.retry(cardId))
  );
}

export class RemoveUpload extends Command.Service<RemoveUpload>()(
  "cards/RemoveUpload",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(({ cardId }) =>
    Effect.sync(() => pendingUploads.remove(cardId))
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
