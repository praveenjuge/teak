import { Effect } from "effect";
import type { AppStore } from "@/lib/appStore/store";
import { cardFileFormat } from "@/lib/cardTypes";
import { markdownTools } from "@/lib/markdownLater";
import { prefetchCardModalMedia } from "@/lib/prefetchCardMedia";
import { cardQueries } from "@/lib/queries/cards";
import { preloadOpenCard } from "../card-modal/loadOpenCard";
import {
  fileTextProps,
  requestPreparedText,
} from "../card-previews/preparedTextCache";
import { preloadMarkdownTextEditor } from "../text-editor/richEditorLater";
import type { CardWithUrls } from "./types";

/**
 * Gets ready for a card to open: its dialog and picture, and with `detail`
 * everything it reads from the server.
 */
export const warmCard = (
  store: AppStore,
  { fileUrl, ...rest }: CardWithUrls,
  detail: boolean
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const { id, type } = rest;
    const text =
      type === "document" &&
      fileTextProps({ cardId: id, fileUrl, format: cardFileFormat(rest) });
    return Effect.all(
      [
        preloadOpenCard,
        Effect.sync(() => prefetchCardModalMedia({ ...rest, fileUrl })),
        text ? Effect.ignore(requestPreparedText(text)) : Effect.void,
        detail
          ? Effect.ignore(store.prefetch(cardQueries.byUrlId({ id })))
          : Effect.void,
        type === "text" ? Effect.ignore(markdownTools) : Effect.void,
        detail && type === "text"
          ? Effect.ignore(preloadMarkdownTextEditor)
          : Effect.void,
      ],
      { concurrency: "unbounded", discard: true }
    );
  });
