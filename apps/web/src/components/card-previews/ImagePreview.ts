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
import type { Translations } from "@/lib/i18n";
import {
  LightboxLabels,
  lightbox,
  lightboxFit,
  lightboxLabels,
  Measured,
  MeasureImage,
  MediaSize,
} from "./lightbox";

const TALL_IMAGE_RATIO = 1.5;
/** Past twice its size a picture is only blurry. */
const LARGEST_ZOOM = 2;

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
const Clicked = Schema.TaggedStruct("Clicked", { id: Schema.String });
const Closed = Schema.TaggedStruct("Closed", {});
const Message = Schema.Union([
  Loaded,
  Failed,
  Clicked,
  Closed,
  Measured,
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
    /** Fills the width, however high that makes it. */
    tall: Schema.Boolean,
    alt: Schema.String,
    labels: LightboxLabels,
    unavailable: Schema.String,
  }),
  model: Schema.Struct({
    enlarged: Schema.Boolean,
    loaded: Schema.Boolean,
    media: Media,
    /** Measured each time the picture is enlarged. */
    size: Schema.NullOr(MediaSize),
  }),
  message: Message,
}).make({
  init: ($) => ({
    enlarged: false,
    loaded: false,
    media: mediaOf($.props.src),
    size: null,
  }),
  onPropsChange: (props, previous) =>
    props.src === previous.src ? undefined : { _tag: "SourceChanged" },
  update: ($, event) => {
    const { media } = $.model;
    switch (event._tag) {
      case "Loaded":
        return $.evolve({ loaded: true });
      case "Clicked": {
        const { height, width } = $.props;
        return $.run(
          MeasureImage.make({ fallback: { height, width }, id: event.id })
        );
      }
      case "Measured":
        return $.evolve({ enlarged: true, size: event.size });
      case "Closed":
        return $.evolve({ enlarged: false });
      case "SourceChanged":
        return $.evolve({ loaded: false, media: mediaOf($.props.src) });
      case "Refreshed":
        return $.evolve({ loaded: false, media: refreshed(media, event) });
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
  view: (h, { enlarged, loaded, media, size }) => {
    const p = h.props;
    if (!media.src || media.failed) {
      return h.p.class("text-muted-foreground text-sm").children(p.unavailable);
    }
    // A new picture is a new element, so its load is checked again.
    const image = h.img
      .key(media.src)
      .attrs({
        id: h.id("image"),
        src: media.src,
        width: String(p.width),
        height: String(p.height),
        alt: p.alt,
        "data-fit": p.tall ? "width" : "contain",
        "data-loading": loaded ? undefined : "true",
      })
      .class(
        "relative block h-auto rounded-md object-contain shadow-sm",
        p.tall ? "w-full" : "max-h-[60dvh] max-w-full",
        // Its room is kept while it loads, so what is under it doesn't move.
        !(p.tall || loaded) &&
          "w-[min(var(--image-width),60dvh*var(--image-ratio))]",
        !p.tall && loaded && "w-auto"
      )
      .style({
        "--image-ratio": String(p.height > 0 ? p.width / p.height : 1),
        "--image-width": `${p.width}px`,
      })
      .on("load", Loaded.make({}))
      .on("error", Failed.make({}))
      .onMount(checkLoaded());
    const fit =
      size && lightboxFit(size, Math.max(size.width, p.width) * LARGEST_ZOOM);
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
        h.button
          .key("enlarge")
          .attrs({
            "aria-description": p.labels.open,
            "aria-haspopup": "dialog",
            type: "button",
          })
          .class(
            "focus-visible:ring-ring relative block max-w-full min-w-0 cursor-zoom-in rounded-md outline-none focus-visible:ring-2",
            p.tall && "w-full"
          )
          .on("click", Clicked.make({ id: h.id("image") }))
          .children(image),
        fit &&
          lightbox(
            h,
            {
              close: Closed.make({}),
              labels: p.labels,
              name: p.alt,
              open: enlarged,
            },
            [
              h.img
                .key(media.src)
                .attrs({ alt: p.alt, src: media.src })
                // A see-through picture needs its page under it.
                .class("bg-background block cursor-zoom-out", fit.class)
                .style(fit.style)
                .on("click", Closed.make({})),
            ]
          )
      );
  },
});

export const imagePreviewProps = (card: ClientCard, i18n: Translations) => {
  const t = i18n.t("cardPreviews.image");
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
    labels: lightboxLabels(i18n),
    unavailable: card.fileName || t("unavailable"),
  };
};

export const gifPreviewProps = (
  card: ClientCard,
  src: string,
  i18n: Translations
) => ({
  ...imagePreviewProps(card, i18n),
  alt: card.fileName || card.content || i18n.t("cardPreviews.video")("gifAlt"),
  src,
  tall: true,
});
