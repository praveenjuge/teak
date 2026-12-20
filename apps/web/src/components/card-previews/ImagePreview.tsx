import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import { useState } from "react";
import { useMediaUrlRecovery } from "@/components/media";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard } from "@/lib/cardTypes";
import { fire } from "@/lib/scoped";

interface ImagePreviewProps {
  card: ClientCard;
}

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
const ImageEvent = Schema.Union([Loaded, Failed]);
// Cached images can finish before the load listener is attached.
const checkLoaded = Mount.make(
  "CheckPreviewImage",
  {},
  (node: HTMLImageElement) =>
    Effect.sync(() =>
      node.complete && node.naturalWidth > 0 ? Loaded.make({}) : Component.noop
    )
);
const Picture = Html.component({
  name: "ImagePreview",
  props: Schema.Struct({
    src: Schema.NullOr(Schema.String),
    width: Schema.Number,
    height: Schema.Number,
    tall: Schema.Boolean,
    alt: Schema.String,
    unavailable: Schema.String,
  }),
  model: Schema.Struct({ loaded: Schema.Boolean }),
  message: ImageEvent,
  events: Failed,
}).make({
  init: () => ({ loaded: false }),
  update: ($, event) =>
    event._tag === "Loaded" ? $.evolve({ loaded: true }) : $.emit(event),
  view: (h, { loaded }) => {
    const p = h.props;
    if (!p.src) {
      return h.p.class("text-muted-foreground text-sm").children(p.unavailable);
    }
    const image = h.img
      .attrs({
        src: p.src,
        width: String(p.width),
        height: String(p.height),
        alt: p.alt,
        "data-fit": p.tall ? "width" : "contain",
        "data-loading": loaded ? undefined : "true",
      })
      .class(
        "relative block h-auto rounded-md object-contain shadow-sm",
        p.tall ? "w-full" : "max-h-[60dvh] w-auto max-w-full md:max-h-full"
      )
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

export function ImagePreview({ card }: ImagePreviewProps) {
  const t = useTranslations("cardPreviews.image");
  const src = card.detailUrl ?? card.thumbnailUrl ?? card.fileUrl;
  const media = useMediaUrlRecovery({ cardId: card.id, src });
  const [failed, setFailed] = useState<string | null>(null);
  const url = media.src ?? null;
  const { fileWidth: width, fileHeight: height } = card;
  const tall =
    typeof width === "number" &&
    typeof height === "number" &&
    width > 0 &&
    height / width >= TALL_IMAGE_RATIO;
  return (
    <EffectView
      component={Picture}
      key={url}
      onEmit={() => {
        if (url) {
          fire(
            Effect.tap(media.retry(url), (retrying) =>
              Effect.sync(() => {
                if (!retrying) {
                  setFailed(url);
                }
              })
            )
          );
        }
      }}
      props={{
        src: failed === url ? null : url,
        width: width ?? 512,
        height: height ?? 512,
        tall,
        alt: imageAltText(card, t("alt")),
        unavailable: card.fileName || t("unavailable"),
      }}
    />
  );
}
