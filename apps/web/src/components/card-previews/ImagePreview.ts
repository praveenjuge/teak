import type { TeakTranslator } from "@teak/i18n";
import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import {
  Media,
  mediaOf,
  Refreshed,
  RefreshMedia,
  refreshable,
  refreshed,
} from "@/components/media/freshMedia";
import type { ClientCard } from "@/lib/cardTypes";

const TALL_IMAGE_RATIO = 1.5;

export const imageAltText = (
  card: Pick<ClientCard, "aiSummary" | "content" | "fileName">,
  fallback: string
): string =>
  [card.content, card.aiSummary, card.fileName]
    .map((value) => value?.trim())
    .find(Boolean) ?? fallback;

export const MEDIA_LOADING_CLASS = "animate-pulse bg-muted";

const Loaded = Schema.TaggedStruct("Loaded", {});
const Failed = Schema.TaggedStruct("Failed", {});
const Message = Schema.Union([
  Loaded,
  Failed,
  Refreshed,
  Schema.TaggedStruct("SourceChanged", {}),
]);
// Cached images can finish before the load listener is attached.
const checkLoaded = Mount.make(
  "CheckPreviewImage",
  {},
  (node: HTMLImageElement) =>
    Effect.sync(() =>
      node.complete && node.naturalWidth > 0 ? Loaded.make({}) : Component.noop
    )
);
export const ImagePreview = Html.component({
  name: "ImagePreview",
  props: Schema.Struct({
    cardId: Schema.String,
    src: Schema.NullOr(Schema.String),
    width: Schema.Number,
    height: Schema.Number,
    tall: Schema.Boolean,
    alt: Schema.String,
    unavailable: Schema.String,
  }),
  model: Schema.Struct({ loaded: Schema.Boolean, media: Media }),
  message: Message,
}).make({
  init: ($) => ({ loaded: false, media: mediaOf($.props.src) }),
  onPropsChange: (props, previous) =>
    props.src === previous.src ? undefined : { _tag: "SourceChanged" },
  update: ($, event) => {
    const { media } = $.model;
    switch (event._tag) {
      case "Loaded":
        return $.evolve({ loaded: true });
      case "SourceChanged":
        return { loaded: false, media: mediaOf($.props.src) };
      case "Refreshed":
        return { loaded: false, media: refreshed(media, event) };
      default: {
        const { cardId } = $.props;
        return media.src && refreshable(media, cardId)
          ? $.evolve({ media: { ...media, retried: true } }).run(
              RefreshMedia.make({ cardId, url: media.src })
            )
          : $.evolve({ media: { ...media, failed: true } });
      }
    }
  },
  view: (h, { loaded, media }) => {
    const p = h.props;
    if (!media.src || media.failed) {
      return h.p.class("text-muted-foreground text-sm").children(p.unavailable);
    }
    // A new picture is a new element, so its load is checked again.
    const image = h.img
      .key(media.src)
      .attrs({
        src: media.src,
        width: String(p.width),
        height: String(p.height),
        alt: p.alt,
        "data-fit": p.tall ? "width" : "contain",
        "data-loading": loaded ? undefined : "true",
      })
      .class(
        "relative block h-auto rounded-md object-contain shadow-sm",
        p.tall ? "w-full" : "max-h-[60dvh] max-w-full modal:max-h-full",
        // Its room is kept while it loads, so what is under it doesn't move.
        !(p.tall || loaded) &&
          "w-[min(var(--image-width),60dvh*var(--image-ratio))] modal:w-auto",
        !p.tall && loaded && "w-auto"
      )
      .style({
        "--image-ratio": String(p.height > 0 ? p.width / p.height : 1),
        "--image-width": `${p.width}px`,
      })
      .on("load", Loaded.make({}))
      .on("error", Failed.make({}))
      .onMount(checkLoaded());
    return h.div
      .class(
        "relative flex w-full justify-center",
        p.tall
          ? "min-h-full max-w-3xl items-start self-start"
          : "h-full items-center"
      )
      .children(
        !loaded &&
          h.div
            .attrs({ "aria-hidden": "true", "data-slot": "media-loading" })
            .class("absolute inset-0 rounded-md", MEDIA_LOADING_CLASS),
        image
      );
  },
});

export const imagePreviewProps = (
  card: ClientCard,
  t: TeakTranslator<"cardPreviews.image">
) => {
  const { fileWidth: width, fileHeight: height } = card;
  return {
    cardId: card.id,
    src: card.detailUrl ?? card.thumbnailUrl ?? card.fileUrl ?? null,
    width: width ?? 512,
    height: height ?? 512,
    tall:
      typeof width === "number" &&
      typeof height === "number" &&
      width > 0 &&
      height / width >= TALL_IMAGE_RATIO,
    alt: imageAltText(card, t("alt")),
    unavailable: card.fileName || t("unavailable"),
  };
};
